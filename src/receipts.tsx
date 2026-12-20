import {
  Action,
  ActionPanel,
  Color,
  Icon,
  LaunchType,
  List,
  launchCommand,
  openExtensionPreferences,
} from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import type { Receipt } from "./core/contracts";
import { groupByDay, spendSubtitle } from "./ui/receipts";
import { ReceiptActions, ReceiptMetadata, statusIcon } from "./ui/ReceiptView";
import { services as makeServices } from "./ui/services";
import { clockTime, receiptCost, statusText } from "./ui/wording";

export default function Command() {
  const services = useMemo(makeServices, []);
  const [receipts, setReceipts] = useState<Receipt[]>();
  const [spent, setSpent] = useState<number>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(undefined);
    Promise.all([services.ledger.list(), services.ledger.totalToday()])
      .then(([list, total]) => {
        if (!live) return;
        setReceipts(list);
        setSpent(total);
      })
      .catch(
        (reason: unknown) => live && setError(reason instanceof Error ? reason.message : "Could not read receipts."),
      );
    return () => {
      live = false;
    };
  }, [services, attempt]);

  const days = receipts ? groupByDay(receipts) : [];
  const subtitle = spent === undefined ? undefined : spendSubtitle(spent, services.dailyCapMicros);
  return (
    <List
      isLoading={!receipts && !error}
      isShowingDetail={!!receipts?.length}
      navigationTitle={subtitle ? `Receipts · ${subtitle}` : "Receipts"}
      searchBarPlaceholder="Filter by tool, status or run ID"
    >
      {error ? (
        <List.EmptyView
          icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
          title="Could not read receipts"
          description={error}
          actions={
            <ActionPanel>
              <Action title="Try Again" icon={Icon.ArrowClockwise} onAction={() => setAttempt((n) => n + 1)} />
              <Action.CopyToClipboard title="Copy Error" content={error} />
            </ActionPanel>
          }
        />
      ) : (
        <List.EmptyView
          icon={Icon.Receipt}
          title="No receipts yet"
          description="Each tool run in Do Anything leaves a receipt here with the charge Monid reported."
          actions={
            <ActionPanel>
              <Action
                title="Ask Do Anything"
                icon={Icon.Stars}
                onAction={() => launchCommand({ name: "do-anything", type: LaunchType.UserInitiated })}
              />
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      )}
      {days.map((day) => (
        <List.Section key={day.key} title={day.title} subtitle={day.subtitle}>
          {day.receipts.map((receipt) => (
            <List.Item
              key={receipt.source + receipt.runId}
              icon={statusIcon(receipt.status)}
              title={receipt.provider + receipt.endpoint}
              keywords={[receipt.runId, statusText[receipt.status], receipt.provider]}
              accessories={[
                ...(receipt.source === "replay" ? [{ tag: { value: "Replay", color: Color.Purple } }] : []),
                { text: receiptCost(receipt) },
                { text: clockTime(receipt.finishedAt) },
              ]}
              detail={<List.Item.Detail metadata={<ReceiptMetadata receipt={receipt} inList />} />}
              actions={
                <ActionPanel>
                  <ReceiptActions receipt={receipt} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ))}
    </List>
  );
}
