import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  List,
  Toast,
  openExtensionPreferences,
  showToast,
  useNavigation,
} from "@raycast/api";
import { randomUUID } from "node:crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import { createOwnerAssignment, ensureOwnerImessage, type OwnerImessageState } from "../core/monid/photon";
import type { Services } from "./services";

/** Copy for each owner iMessage state. Kept apart from JSX so tests can read it. */
export function ownerSetupCopy(state: OwnerImessageState) {
  switch (state.state) {
    case "needs_owner_handle":
      return {
        title: "Add your phone or email",
        description: "iMessage only ever goes to you. Set Owner Phone or Owner Email in preferences.",
      };
    case "needs_assignment":
      return {
        title: "Get your iMessage number",
        description: "Monid gives you one number that only texts you. This step runs only if Monid reports it as free.",
      };
    case "waiting_for_owner_text":
      return {
        title: `Text ${state.assignedPhoneNumber} once from your iPhone`,
        description: `Text ${state.assignedPhoneNumber} once from your iPhone. Then press Check again.`,
      };
    case "ready":
      return { title: "iMessage is ready", description: `Messages come to you from ${state.assignedPhoneNumber}.` };
  }
}

/** Connect the owner's own iMessage line. Every step is free, and messages can only reach the owner. */
export function OwnerSetupView({ services }: { services: Services }) {
  const { pop } = useNavigation();
  const [state, setState] = useState<OwnerImessageState>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(true);
  // One key per screen, reused if the user presses Confirm again after a failure.
  const key = useRef(randomUUID());
  const ownerHandle = services.owner.ownerPhone || services.owner.ownerEmail;

  const run = useCallback(async (step: (signal: AbortSignal) => Promise<OwnerImessageState>) => {
    setBusy(true);
    setError(undefined);
    const abort = new AbortController();
    try {
      setState(await step(abort.signal));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const check = useCallback(
    () => run((signal) => ensureOwnerImessage({ client: services.client, kv: services.kv, ownerHandle, signal })),
    [run, ownerHandle],
  );
  useEffect(() => {
    void check();
  }, [check]);

  if (error || !state)
    return (
      <List isLoading={busy} navigationTitle="iMessage Setup">
        {!busy && (
          <List.EmptyView
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            title="Could not check iMessage"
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

  const copy = ownerSetupCopy(state);
  const actions = (() => {
    switch (state.state) {
      case "needs_owner_handle":
        return <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />;
      case "needs_assignment":
        return (
          <Action
            title="Confirm and Get Number (Free)"
            icon={Icon.CheckCircle}
            onAction={() =>
              !busy &&
              run((signal) =>
                createOwnerAssignment({
                  client: services.client,
                  kv: services.kv,
                  ownerHandle,
                  signal,
                  idempotencyKey: key.current,
                }),
              )
            }
          />
        );
      case "waiting_for_owner_text":
        return (
          <>
            <Action
              title="Check Again"
              icon={Icon.ArrowClockwise}
              onAction={async () => {
                await check();
                await showToast({ style: Toast.Style.Success, title: "Checked" });
              }}
            />
            <Action.CopyToClipboard title="Copy Number" content={state.assignedPhoneNumber} />
          </>
        );
      case "ready":
        return <Action title="Done" icon={Icon.Check} onAction={pop} />;
    }
  })();

  return (
    <Detail
      isLoading={busy}
      navigationTitle="iMessage Setup"
      markdown={`## ${copy.title}\n\n${copy.description}`}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Messages Go To" text={ownerHandle ? `${ownerHandle} (you)` : "Not set"} />
          {"assignedPhoneNumber" in state && (
            <Detail.Metadata.Label title="Your iMessage Number" text={state.assignedPhoneNumber} />
          )}
          <Detail.Metadata.TagList title="Status">
            <Detail.Metadata.TagList.Item
              text={state.state === "ready" ? "Ready" : "Setup needed"}
              color={state.state === "ready" ? Color.Green : Color.Orange}
            />
          </Detail.Metadata.TagList>
        </Detail.Metadata>
      }
      actions={<ActionPanel>{actions}</ActionPanel>}
    />
  );
}
