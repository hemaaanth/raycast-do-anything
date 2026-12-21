import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Form,
  Icon,
  LaunchType,
  List,
  Toast,
  launchCommand,
  openExtensionPreferences,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { AgentRequest } from "../agent/types";
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { AnswerView } from "./AnswerView";
import { BatchConfirmView, ConfirmView, confirmMarkdown } from "./ConfirmView";
import { OwnerSetupView } from "./OwnerSetupView";
import { DailyLimitView } from "./DailyLimitView";
import { errorAction, errorMessage, errorTitle, overDailyLimit } from "./errors";
import { aim, selected, startFollow, type Follow } from "./follow";
import { OwnerEmailSetupView } from "./OwnerEmailSetupView";
import { isAgentMailSend } from "./plan";
import { receiptLines, uniqueReceipts } from "./receipts";
import { ReceiptView, RequestReceipts } from "./ReceiptView";
import type { Services } from "./services";
import {
  askFields,
  isBatch,
  isScript,
  runStepIds,
  scriptStepIds,
  sessionView,
  type AskEvent,
  type ConfirmEvent,
  type ConfirmRun,
  type SessionState,
  type StepEvent,
} from "./session";
import { WalletEmptyView } from "./SetupView";
import { useAgentSession } from "./useAgentSession";
import { RunToast, type ToastUpdate } from "./pump";
import { scriptBody } from "./script";
import { runLabel, runningTitle, scriptOver, toastPrice, workingRows, type WorkRow } from "./tools";
import type { RunnablePrice } from "./ConfirmView";
import { useBudget } from "./useBudget";
import { escapeMarkdown, isEmailSend, priceBlock, resultNoun, truncate } from "./wording";

interface Props {
  services: Services;
  request: AgentRequest;
}

/** One agent turn: steps while it works, then Confirm, Ask, Answer or Receipt. */
export function SessionView({ services, request }: Props) {
  const { pop, push } = useNavigation();
  // One toast per approved run. It starts the moment ↵ is pressed and ends on the run's receipt, error or end.
  // It follows the agent's events, not this screen, so it still ends on the charge after the screen closed.
  const run = useRef<{ tracker: RunToast; toast: Promise<Toast> }>(undefined);
  const mounted = useRef(true);
  const { state, decide, answer, cancel, runInFlight } = useAgentSession(services, request, (event) => {
    const current = run.current;
    const update = current?.tracker.next(event);
    if (current && update)
      void current.toast.then((toast) =>
        settleToast(toast, update, (receipt) => {
          if (!mounted.current) return false;
          push(<ReceiptView receipt={receipt} look={receiptLook(receipt)} />);
          return true;
        }),
      );
  });
  const view = sessionView(state);
  // A receipt keeps the icon its run had on Confirm and Working.
  const stateRef = useRef(state);
  stateRef.current = state;
  const receiptLook = (receipt: Receipt) => {
    const confirm = stateRef.current.confirm;
    return receiptLines([receipt], confirm?.decision === "approved" ? confirm.runs : [])[0].look;
  };

  const approve = (event: ConfirmEvent, message: string) => {
    if (run.current?.tracker.runId === event.id) return;
    // A run still spinning from an earlier Confirm ended without news. Never leave it over this one.
    if (run.current && !run.current.tracker.done) void run.current.toast.then((toast) => toast.hide());
    decide(event.id, true);
    const first = event.runs[0];
    const script = isScript(event);
    run.current = {
      tracker: script
        ? new RunToast(event.id, scriptStepIds(event), { script: true })
        : new RunToast(event.id, runStepIds(event)),
      toast: showToast({
        style: Toast.Style.Animated,
        title: script
          ? "Running script…"
          : event.runs.length > 1
            ? `Running ${event.runs.length} tools…`
            : runningTitle(first.tool, first.isSend, first.purpose),
        message,
      }),
    };
  };

  useEffect(
    () => () => {
      mounted.current = false;
      // An approved run in flight keeps its toast: it ends on the charge. Anything else must not keep spinning.
      const current = run.current;
      if (current && !current.tracker.done && !runInFlight()) void current.toast.then((toast) => toast.hide());
    },
    [],
  );

  switch (view.screen) {
    case "confirm":
      return (
        <AgentConfirm
          services={services}
          event={view.event}
          onConfirm={(message) => approve(view.event, message)}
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
          runs={state.confirm?.decision === "approved" ? state.confirm.runs : undefined}
        />
      );
    case "receipt":
      return (
        <ReceiptView
          receipt={view.receipt}
          look={receiptLook(view.receipt)}
          actions={<Action title="Done" icon={Icon.Check} onAction={pop} />}
        />
      );
    case "error":
      if (errorAction(view.code) === "wallet") return <WalletEmptyView />;
      if (view.code === "DAILY_LIMIT") return <DailyLimitView services={services} onCancel={pop} />;
      // Email needs a one-time setup. Show it in place; "Send Email Now" runs this request again.
      if (errorAction(view.code) === "email") return <OwnerEmailSetupView services={services} request={request} />;
      return (
        <RunErrorView
          services={services}
          request={request}
          code={view.code}
          message={view.message}
          receipts={state.receipts}
          runs={state.confirm?.decision === "approved" ? state.confirm.runs : undefined}
        />
      );
  }

  const approved = state.confirm?.decision === "approved" ? state.confirm : undefined;
  return (
    <WorkingList
      request={request.request}
      rows={workingRows(state)}
      // Once a paid run is approved it is at Monid. Closing ends the agent after the run, never the run.
      approvedPaid={!!approved && approved.totalMaxCostMicros > 0 && !runsFinished(state, approved)}
      actions={
        approved ? (
          <WorkingActions approved inspect={<RunDetails services={services} event={approved} />} onClose={pop} />
        ) : (
          <WorkingActions
            onCancel={() => {
              cancel();
              pop();
            }}
          />
        )
      }
    />
  );
}

/**
 * Ends an approved run's toast in place. "Show Receipt" opens the receipt here while the screen is open,
 * else the Receipts command, where the run's receipt is recorded.
 */
export function settleToast(toast: Toast, update: ToastUpdate, openReceipt?: (receipt: Receipt) => boolean) {
  if (update === "hide") {
    void toast.hide();
    return;
  }
  toast.style = update.style === "failure" ? Toast.Style.Failure : Toast.Style.Success;
  toast.title = update.title;
  toast.message = undefined;
  const receipt = update.receipt;
  if (update.receipts && !receipt)
    toast.primaryAction = {
      title: "Show Receipts",
      onAction: () => void launchCommand({ name: "receipts", type: LaunchType.UserInitiated }),
    };
  if (receipt)
    toast.primaryAction = {
      title: "Show Receipt",
      onAction: () => {
        if (!openReceipt?.(receipt)) void launchCommand({ name: "receipts", type: LaunchType.UserInitiated });
      },
    };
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

/**
 * The Working list's actions. Before approval ↵ is Cancel.
 * After approval ↵ only inspects the run: a second or held ↵ can never stop, close or cancel anything.
 * Close (⌘↵ or Esc) leaves the screen; the approved run still finishes and records its receipt.
 */
export function WorkingActions(
  props: { approved: true; inspect: ReactElement; onClose: () => void } | { approved?: false; onCancel: () => void },
) {
  if (!props.approved)
    return (
      <ActionPanel>
        <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
      </ActionPanel>
    );
  return (
    <ActionPanel>
      <Action.Push title="Inspect Run" icon={Icon.Eye} target={props.inspect} />
      <Action title="Close" icon={Icon.XMarkCircle} onAction={props.onClose} />
    </ActionPanel>
  );
}

/** Steps while the agent works. After an approved paid run the subtitle says closing does not stop the charge. */
export function WorkingList(props: { request: string; rows: WorkRow[]; approvedPaid: boolean; actions: ReactElement }) {
  const spin = useSpinner(props.rows.some((row) => row.active));
  const actions = props.actions;
  // Follow mode: select the row that shows what is happening now, so Raycast keeps it in view.
  // The ref changes only when the target moves, so a re-render with the same rows changes nothing.
  const follow = useRef<Follow>(startFollow(Date.now()));
  follow.current = aim(follow.current, props.rows, Date.now());
  return (
    <List
      isLoading
      navigationTitle="Working"
      searchBarPlaceholder={truncate(props.request, 80)}
      filtering={false}
      actions={actions}
      selectedItemId={follow.current.following ? follow.current.target : undefined}
      onSelectionChange={(id) => {
        follow.current = selected(follow.current, id, Date.now());
      }}
    >
      <List.Section title={truncate(props.request, 80)} subtitle={props.approvedPaid ? approvedSubtitle : undefined}>
        {props.rows.map((row) => (
          <List.Item
            key={row.id}
            id={row.id}
            icon={{ source: Icon[row.icon], tintColor: row.tint ? Color[row.tint] : undefined }}
            title={row.title}
            subtitle={row.subtitle}
            accessories={workAccessories(row, spin)}
            actions={actions}
          />
        ))}
      </List.Section>
    </List>
  );
}

/**
 * A running row spins. A finished run shows its real cost (or failure) as a tag, then its time as quiet text.
 * A script tool that may run more than once tags each call first: "call 2".
 */
export function workAccessories(row: WorkRow, spin: Icon): List.Item.Accessory[] {
  const call = row.call ? [{ tag: { value: `call ${row.call}`, color: Color.SecondaryText } }] : [];
  if (row.active) return [...call, { icon: { source: spin, tintColor: Color.SecondaryText } }];
  return [
    ...call,
    ...(row.tag ? [{ tag: { value: row.tag.value, color: Color[row.tag.tint] } }] : []),
    ...(row.note ? [{ text: { value: row.note, color: Color.SecondaryText } }] : []),
  ];
}

/** Closing never stops an approved run or loses its receipt, so this line is the whole truth. */
export const approvedSubtitle = "Closing does not stop the charge";

/**
 * True once every approved run has its receipt (one run) or its done or failed step (a batch).
 * A script may call a tool fewer times than allowed, so it is finished once it can make no more calls.
 */
export function runsFinished(state: SessionState, approved: ConfirmEvent & { at: number }) {
  if (isScript(approved)) return scriptOver(state, approved);
  const ids = runStepIds(approved);
  if (ids.length === 1 && state.receipts.some((receipt) => receipt.at > approved.at)) return true;
  return ids.every((id) => state.steps.some((step) => step.id === id && step.status !== "active"));
}

/** The runs the user approved, read-only. It has no actions, so ↵ here does nothing. */
export function RunDetails(props: { services: Services; event: ConfirmEvent }) {
  const parts = props.event.runs.map((run) => {
    const price = runPrice(run);
    const label = runLabel(run);
    // The full tool id is here, one keypress from the Working list.
    const head = `**${escapeMarkdown(label.title)}**\n\n\`${label.id}\``;
    if (price.kind === "unsupported") return `${head}\n\nMonid did not report a price.`;
    return (
      `${head}\n\n` +
      confirmMarkdown({
        tool: run.tool,
        input: run.input,
        isSend: run.isSend,
        price,
        recipient: runRecipient(props.services, run),
      })
    );
  });
  return <Detail navigationTitle="Approved Run" markdown={parts.join("\n\n---\n\n")} />;
}

function runPrice(run: ConfirmRun) {
  return priceBlock(
    run.classification,
    run.maxResults ?? 1,
    run.tool.price?.type,
    resultNoun(run.tool),
    isEmailSend(run.tool),
  );
}

function runRecipient(services: Services, run: ConfirmRun) {
  return run.recipient ?? (isAgentMailSend(run.tool) ? services.owner.ownerEmail : undefined);
}

/**
 * Each run's price, or undefined when any price is missing or differs from the cap the agent will send.
 * A script tool may run up to `maxCalls` times at one exact price per call, so its cap is that price × maxCalls.
 * Everything else must match exactly.
 */
export function batchPrices(event: ConfirmEvent): RunnablePrice[] | undefined {
  if (!event.runs.length) return undefined;
  const runnable: RunnablePrice[] = [];
  for (const run of event.runs) {
    const price = runPrice(run);
    const calls = run.maxCalls ?? 1;
    if (price.kind === "unsupported" || !Number.isInteger(calls) || calls < 1) return undefined;
    // Only an exact price can be multiplied into a hard cap.
    if (calls > 1 && price.kind !== "exact") return undefined;
    const capped = calls > 1 ? { ...price, maxCostMicros: price.maxCostMicros * calls, maxCalls: calls } : price;
    if (capped.maxCostMicros !== run.maxCostMicros) return undefined;
    runnable.push(capped);
  }
  const sum = event.runs.reduce((total, run) => total + run.maxCostMicros, 0);
  return sum === event.totalMaxCostMicros ? runnable : undefined;
}

export function capCopy(priceMicros: number, capMicros: number) {
  return capMicros > 0
    ? `This run can cost up to ${formatMicros(priceMicros)}. Your daily limit is ${formatMicros(capMicros)}. Nothing was run.`
    : `This run can cost up to ${formatMicros(priceMicros)}. Paid runs are off until you set a daily spend limit. Nothing was run.`;
}

/**
 * What Confirm may show. Every check uses the batch total, so the daily limit covers all runs together.
 * `committedMicros` is undefined while the ledger loads and null when it is not known.
 */
export function confirmGate(event: ConfirmEvent, capMicros: number, committedMicros: number | null | undefined) {
  const prices = batchPrices(event);
  // Never show a price that differs from the cap the agent will send. A send is always confirmed on its own.
  if (!prices || (event.runs.length > 1 && !isBatch(event) && !isScript(event))) return { kind: "mismatch" } as const;
  const total = event.totalMaxCostMicros;
  if (total > capMicros) return { kind: "over-cap" } as const;
  if (committedMicros === undefined) return { kind: "loading" } as const;
  if (committedMicros != null && overDailyLimit(committedMicros, total, capMicros))
    return { kind: "daily-limit", committedMicros } as const;
  return { kind: "ok", prices } as const;
}

/** The agent asked to run something paid or a send. The agent owns the idempotency key. */
function AgentConfirm(props: {
  services: Services;
  event: ConfirmEvent;
  /** Receives the running toast's message: the price, marked "Est." when it is an estimate. */
  onConfirm: (message: string) => void;
  onCancel: () => void;
}) {
  const { event } = props;
  const budget = useBudget(props.services);
  const gate = confirmGate(event, props.services.dailyCapMicros, budget.committedMicros);
  const total = event.totalMaxCostMicros;
  if (gate.kind === "mismatch")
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
  // The daily limit applies to the whole batch: the total, not one tool.
  if (gate.kind === "over-cap")
    return (
      <List navigationTitle="Daily Limit">
        <List.EmptyView
          icon={{ source: Icon.Gauge, tintColor: Color.Orange }}
          title="Raise your daily spend limit"
          description={capCopy(total, props.services.dailyCapMicros)}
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
  if (gate.kind === "loading") return <List isLoading navigationTitle="Confirm" />;
  if (gate.kind === "daily-limit")
    return (
      <DailyLimitView services={props.services} committedMicros={gate.committedMicros} onCancel={props.onCancel} />
    );
  const { prices } = gate;
  // A script is one decision even with one tool: its rows show each tool's cap for all its calls.
  if (isScript(event))
    return (
      <BatchConfirmView
        items={event.runs.map((run, index) => ({
          id: runStepIds(event)[index],
          tool: run.tool,
          input: run.input,
          purpose: run.purpose,
          price: prices[index],
        }))}
        totalMicros={total}
        budget={budget}
        script={{ body: scriptBody(event.runs) }}
        onConfirm={() => props.onConfirm(total === 0 ? "Free" : `up to ${formatMicros(total)}`)}
        onCancel={props.onCancel}
      />
    );
  if (isBatch(event))
    return (
      <BatchConfirmView
        items={event.runs.map((run, index) => ({
          id: runStepIds(event)[index],
          tool: run.tool,
          input: run.input,
          purpose: run.purpose,
          price: prices[index],
        }))}
        totalMicros={total}
        budget={budget}
        onConfirm={() =>
          props.onConfirm(
            prices.some((price) => price.kind === "estimate")
              ? `Est. up to ${formatMicros(total)}`
              : formatMicros(total),
          )
        }
        onCancel={props.onCancel}
      />
    );
  const run = event.runs[0];
  const price = prices[0];
  return (
    <ConfirmView
      tool={run.tool}
      input={run.input}
      price={price}
      isSend={run.isSend}
      purpose={run.purpose}
      recipient={runRecipient(props.services, run)}
      budget={budget}
      onConfirm={() => props.onConfirm(toastPrice(price))}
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

/** The note on the error screen when tools of this request already ran at Monid. */
export const chargedNote = "Tools ran and were charged. See Receipts.";

/**
 * The error screen. When a run of this request already has a receipt, it says so and offers
 * View Receipts first, so a person never thinks a failed request cost nothing.
 */
export function RunErrorView({
  services,
  request,
  code,
  message,
  receipts,
  runs,
}: {
  services: Services;
  request: AgentRequest;
  code: string;
  message: string;
  receipts: readonly Receipt[];
  runs?: Parameters<typeof RequestReceipts>[0]["runs"];
}) {
  const action = errorAction(code);
  const unique = uniqueReceipts(receipts);
  const charged = unique.length ? unique : undefined;
  return (
    <List navigationTitle="Do Anything">
      <List.EmptyView
        icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
        title={errorTitle(code)}
        description={charged ? `${errorMessage(code, message)}\n\n${chargedNote}` : errorMessage(code, message)}
        actions={
          <ActionPanel>
            {charged ? (
              <Action.Push
                title="View Receipts"
                icon={Icon.Receipt}
                shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
                target={<RequestReceipts receipts={charged} runs={runs} />}
              />
            ) : null}
            {action === "preferences" ? (
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            ) : action === "imessage" ? (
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
            {action === "preferences" ? null : (
              <Action.CopyToClipboard title="Copy Error" content={`${code}: ${message}`} />
            )}
          </ActionPanel>
        }
      />
    </List>
  );
}
