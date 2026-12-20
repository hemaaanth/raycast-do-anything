import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  List,
  Toast,
  openExtensionPreferences,
  popToRoot,
  showToast,
  useNavigation,
} from "@raycast/api";
import { randomUUID } from "node:crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRequest } from "../agent/types";
import type { Receipt } from "../core/contracts";
import {
  createOwnerInbox,
  ensureOwnerEmail,
  ownerInboxQuery,
  type OwnerEmailState,
  type OwnerInboxResult,
} from "../core/monid/agentmail";
import { ReceiptView } from "./ReceiptView";
import type { Services } from "./services";
import { SessionView } from "./SessionView";
import { useBudget } from "./useBudget";
import { inboxDoneCopy, inboxPendingCopy, inboxPlan, inboxSetupTitle, isInboxPending } from "./email";
import { escapeMarkdown } from "./wording";

interface Props {
  services: Services;
  /** The request that needed email. "Send Email Now" runs it again once setup is done. */
  request?: AgentRequest;
}

/** One-time email setup: the owner's address, then one paid sending inbox that only writes to the owner. */
export function OwnerEmailSetupView({ services, request }: Props) {
  const { push, pop } = useNavigation();
  const [state, setState] = useState<OwnerEmailState>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(true);
  const ownerEmail = services.owner.ownerEmail;
  const abort = useRef(new AbortController());
  useEffect(() => () => abort.current.abort(), []);

  /** Returns the new state, or undefined when the check failed. */
  const check = useCallback(async (): Promise<OwnerEmailState | undefined> => {
    setChecking(true);
    setError(undefined);
    try {
      const next: OwnerEmailState = await ensureOwnerEmail({
        client: services.client,
        kv: services.kv,
        ownerEmail,
        signal: abort.current.signal,
      });
      if (!abort.current.signal.aborted) setState(next);
      return next;
    } catch (reason) {
      if (abort.current.signal.aborted) return;
      if (isInboxPending(reason)) {
        setState({ status: "pending_inbox" });
        return { status: "pending_inbox" };
      }
      setError((reason as Error).message);
    } finally {
      if (!abort.current.signal.aborted) setChecking(false);
    }
  }, [services, ownerEmail]);
  useEffect(() => {
    void check();
  }, [check]);

  const sendNow = request ? (
    <Action.Push
      title="Send Email Now"
      icon={Icon.Envelope}
      target={<SessionView services={services} request={request} />}
    />
  ) : null;

  if (!state)
    return (
      <List isLoading={checking} navigationTitle="Email Setup">
        {!checking && (
          <List.EmptyView
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            title="Could not check email setup"
            description={error}
            actions={
              <ActionPanel>
                <Action title="Check Again" icon={Icon.ArrowClockwise} onAction={check} />
              </ActionPanel>
            }
          />
        )}
      </List>
    );

  switch (state.status) {
    case "needs_owner_email":
      return (
        <Detail
          navigationTitle="Email Setup"
          markdown={"## Add your email\n\nDo Anything sends email only to you. Set Your Email in preferences."}
          actions={
            <ActionPanel>
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      );
    case "ready":
      return (
        <Detail
          isLoading={checking}
          navigationTitle="Email Setup"
          markdown={`## Email is ready\n\nEmail comes to you from ${escapeMarkdown(state.inboxId)}.`}
          metadata={
            <Detail.Metadata>
              <Detail.Metadata.Label title="Sends To" text={`${ownerEmail} (you)`} />
              <Detail.Metadata.Label title="From Inbox" text={state.inboxId} />
            </Detail.Metadata>
          }
          actions={
            <ActionPanel>
              {sendNow ?? (
                <>
                  <Action title="Done" icon={Icon.Checkmark} onAction={pop} />
                  <Action
                    title="Ask Do Anything"
                    icon={Icon.MagnifyingGlass}
                    onAction={() => popToRoot({ clearSearchBar: true })}
                  />
                </>
              )}
            </ActionPanel>
          }
        />
      );
    case "needs_inbox":
      return (
        <CreateInbox
          services={services}
          state={state}
          ownerEmail={ownerEmail ?? ""}
          onPending={() => setState({ status: "pending_inbox" })}
          onDone={(result) =>
            result.receipt
              ? push(<InboxReceipt receipt={result.receipt} result={result} sendNow={sendNow} />)
              : setState(result.state)
          }
        />
      );
    case "pending_inbox":
      // Monid accepted the inbox but has not finished it. No Create Inbox here: that would ask to pay again.
      return (
        <Detail
          isLoading={checking}
          navigationTitle="Email Setup"
          markdown={`## Inbox on its way\n\n${inboxPendingCopy}`}
          metadata={
            <Detail.Metadata>
              <Detail.Metadata.Label title="Sends To" text={`${ownerEmail} (you)`} />
              <Detail.Metadata.TagList title="Status">
                <Detail.Metadata.TagList.Item text="Pending" color={Color.Orange} />
              </Detail.Metadata.TagList>
            </Detail.Metadata>
          }
          actions={
            <ActionPanel>
              <Action
                title="Check Again"
                icon={Icon.ArrowClockwise}
                onAction={async () => {
                  const next = await check();
                  if (next?.status === "pending_inbox")
                    await showToast({ style: Toast.Style.Failure, title: "Still pending" });
                }}
              />
            </ActionPanel>
          }
        />
      );
  }
}

/** The Confirm screen for the inbox. Its idempotency key is made once, when the screen opens. */
function CreateInbox(props: {
  services: Services;
  state: Extract<OwnerEmailState, { status: "needs_inbox" }>;
  ownerEmail: string;
  onDone: (result: OwnerInboxResult) => void;
  onPending: () => void;
}) {
  const { services, state, ownerEmail } = props;
  const { pop } = useNavigation();
  const budget = useBudget(services);
  const key = useRef(randomUUID());
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const [busy, setBusy] = useState(false);
  if (budget.committedMicros === undefined && !busy) return <List isLoading navigationTitle="Email Setup" />;
  const plan = inboxPlan(state, services.dailyCapMicros, busy ? null : budget.committedMicros);

  if (!plan.ok)
    return (
      <List navigationTitle="Email Setup">
        <List.EmptyView
          icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
          title={plan.title}
          description={plan.reason}
          actions={
            <ActionPanel>
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      </List>
    );

  const create = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Creating inbox" });
    try {
      const result = await createOwnerInbox({
        client: services.client,
        kv: services.kv,
        ownerEmail,
        dailyCapMicros: services.dailyCapMicros,
        confirmation: {
          query: ownerInboxQuery(),
          maxCostMicros: plan.price.maxCostMicros,
          idempotencyKey: key.current,
        },
      });
      await toast.hide();
      if (mounted.current) props.onDone(result);
    } catch (reason) {
      if (isInboxPending(reason)) {
        await toast.hide();
        if (mounted.current) props.onPending();
        return;
      }
      // A retry keeps the same key, so Monid returns the first run instead of charging twice.
      toast.style = Toast.Style.Failure;
      toast.title = "Inbox not created";
      toast.message = (reason as Error).message;
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const lines = [
    `## ${inboxSetupTitle(plan.price)}`,
    "",
    "Do Anything needs one sending inbox. You pay once.",
    "",
    busy ? "*Creating the inbox. Keep this window open until the receipt appears.*" : "",
    `**${plan.price.title}**`,
    "",
    "Monid creates one AgentMail inbox. It sends email only to you.",
  ];
  return (
    <Detail
      isLoading={busy}
      navigationTitle="Email Setup"
      markdown={lines.join("\n")}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Price" text={plan.price.short} />
          <Detail.Metadata.Label title="Tool" text="agentmail /create-inboxes" />
          <Detail.Metadata.Label title="Sends To" text={`${ownerEmail} (you)`} />
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Wallet" text={budget.wallet} />
          <Detail.Metadata.Label title="Spent Today" text={budget.spentToday} />
          <Detail.Metadata.Label title="Daily Limit" text={budget.dailyCap} />
        </Detail.Metadata>
      }
      actions={
        busy ? null : (
          <ActionPanel>
            <Action title={`Create Inbox (${plan.price.short})`} icon={Icon.CheckCircle} onAction={create} />
            <Action title="Cancel" icon={Icon.XMarkCircle} onAction={pop} />
          </ActionPanel>
        )
      }
    />
  );
}

function InboxReceipt(props: { receipt: Receipt; result: OwnerInboxResult; sendNow: React.ReactNode }) {
  const copy = inboxDoneCopy(props.result);
  useEffect(() => {
    void showToast({ style: Toast.Style.Success, title: copy.title, message: copy.description });
  }, []);
  return <ReceiptView receipt={props.receipt} actions={props.sendNow} />;
}
