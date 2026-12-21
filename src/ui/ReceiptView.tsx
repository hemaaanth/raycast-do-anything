import { Action, ActionPanel, Color, Detail, Icon, Keyboard, List, type Image } from "@raycast/api";
import type { ReactNode } from "react";
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { receiptCostTag, receiptDuration, receiptLines, receiptTotal, type ReceiptLine } from "./receipts";
import { toolLook, type ToolLook } from "./tools";
import { clockTime, isPending, receiptCost, statusText } from "./wording";

export function statusIcon(status: Receipt["status"]): Image.ImageLike {
  if (status === "COMPLETED") return { source: Icon.CheckCircle, tintColor: Color.Green };
  if (status === "FAILED" || status === "BLOCKED" || status === "TIMED_OUT")
    return { source: Icon.XMarkCircle, tintColor: Color.Red };
  if (status === "STOPPED") return { source: Icon.MinusCircle, tintColor: Color.SecondaryText };
  return { source: Icon.CircleProgress50, tintColor: Color.Orange };
}

function statusColor(status: Receipt["status"]) {
  if (status === "COMPLETED") return Color.Green;
  if (status === "FAILED" || status === "BLOCKED" || status === "TIMED_OUT") return Color.Red;
  return Color.Orange;
}

function resourceText(resource: Record<string, unknown>) {
  const parts = [resource.resourceType, resource.identifier ?? resource.resourceId]
    .filter((part) => typeof part === "string" && part)
    .map(String);
  const action = typeof resource.action === "string" ? resource.action.toLowerCase() : "";
  return (parts.join(" ") || "Resource") + (action ? ` (${action})` : "");
}

/**
 * Shared by the Receipt screen and the Receipts list detail. Charge and status come first, and the list is short,
 * so nothing hides behind the action bar. The run id is one keypress away in Copy Run ID.
 */
export function ReceiptMetadata({ receipt, inList, look }: { receipt: Receipt; inList?: boolean; look?: ToolLook }) {
  const M = inList ? List.Item.Detail.Metadata : Detail.Metadata;
  const replay = receipt.source === "replay";
  const icon = look ?? toolLook(receipt);
  return (
    <M>
      <M.TagList title="Status">
        <M.TagList.Item text={statusText[receipt.status]} color={statusColor(receipt.status)} />
        {replay ? <M.TagList.Item text="Replay" color={Color.Purple} /> : null}
      </M.TagList>
      <M.Label title="Charged" text={receiptCost(receipt)} />
      <M.Label title="Cap Sent" text={formatMicros(receipt.maxCostMicros)} />
      <M.Label title="Duration" text={receiptDuration(receipt)} />
      <M.Label title="Finished" text={isPending(receipt) ? "Not yet" : clockTime(receipt.finishedAt)} />
      <M.Separator />
      <M.Label
        title="Tool"
        text={receipt.provider + receipt.endpoint}
        icon={{ source: Icon[icon.icon], tintColor: Color[icon.tint] }}
      />
      {receipt.resources?.length ? (
        <>
          <M.Separator />
          {receipt.resources.map((resource, index) => (
            <M.Label key={index} title={index === 0 ? "Created" : ""} text={resourceText(resource)} />
          ))}
        </>
      ) : null}
      {receipt.pinId ? <M.Label title="Pinned Refresh" text="Yes" /> : null}
    </M>
  );
}

export function receiptMarkdown(receipt: Receipt) {
  const lines = [`# ${statusText[receipt.status]}`, ""];
  if (receipt.source === "replay") {
    lines.push("**Replay.** This is a recorded run. No request was sent and nothing was charged now.", "");
    lines.push(`The recorded charge was ${formatMicros(receipt.reportedCostMicros)}.`);
  } else if (isPending(receipt)) {
    lines.push("Monid has not finished this run. Its charge shows here once Monid reports it.", "");
    lines.push(`It is capped at ${formatMicros(receipt.maxCostMicros)}.`);
  } else if (receipt.reportedCostMicros === null) {
    lines.push("Monid did not report a charge for this run.", "");
    lines.push(`It was capped at ${formatMicros(receipt.maxCostMicros)}.`);
  } else {
    lines.push(`Monid reported a charge of **${formatMicros(receipt.reportedCostMicros)}**.`);
  }
  lines.push("", `\`${receipt.provider}${receipt.endpoint}\``);
  return lines.join("\n");
}

export function ReceiptActions({ receipt, children }: { receipt: Receipt; children?: ReactNode }) {
  return (
    <>
      {children}
      <ActionPanel.Section>
        <Action.CopyToClipboard
          title="Copy Run ID"
          content={receipt.runId}
          shortcut={Keyboard.Shortcut.Common.CopyName}
        />
        <Action.CopyToClipboard
          title="Copy Receipt as JSON"
          content={JSON.stringify(receipt, null, 2)}
          shortcut={Keyboard.Shortcut.Common.Copy}
        />
      </ActionPanel.Section>
    </>
  );
}

export function ReceiptView({ receipt, actions, look }: { receipt: Receipt; actions?: ReactNode; look?: ToolLook }) {
  return (
    <Detail
      navigationTitle={(receipt.source === "replay" ? "Replay " : "") + "Receipt"}
      markdown={receiptMarkdown(receipt)}
      metadata={<ReceiptMetadata receipt={receipt} look={look} />}
      actions={
        <ActionPanel>
          <ReceiptActions receipt={receipt}>{actions}</ReceiptActions>
        </ActionPanel>
      }
    />
  );
}

/**
 * Every run of one request: one row per run with its charge, time and status, then the total.
 * Amounts come only from the stored receipts. ↵ opens one run's full receipt.
 */
export function ReceiptListView({ lines }: { lines: ReceiptLine[] }) {
  const receipts = lines.map((line) => line.receipt);
  const total = receiptTotal(receipts);
  const replay = receipts.some((receipt) => receipt.source === "replay");
  const runs = `${receipts.length} ${receipts.length === 1 ? "run" : "runs"}`;
  return (
    <List navigationTitle={(replay ? "Replay " : "") + "Receipts"} searchBarPlaceholder="Filter runs">
      <List.Section title={runs}>
        {lines.map(({ receipt, title, subtitle, look }) => {
          const cost = receiptCostTag(receipt);
          return (
            <List.Item
              key={receipt.runId}
              icon={{ source: Icon[look.icon], tintColor: Color[look.tint] }}
              title={title}
              subtitle={subtitle}
              keywords={[receipt.provider, receipt.endpoint]}
              accessories={[
                { tag: { value: cost.value, color: Color[cost.tint] } },
                { text: { value: receiptDuration(receipt), color: Color.SecondaryText } },
                { icon: statusIcon(receipt.status), tooltip: statusText[receipt.status] },
              ]}
              actions={
                <ActionPanel>
                  <ReceiptActions receipt={receipt}>
                    <Action.Push
                      title="Show Receipt"
                      icon={Icon.Receipt}
                      target={<ReceiptView receipt={receipt} look={look} />}
                    />
                  </ReceiptActions>
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
      <List.Section title="Total">
        <List.Item
          icon={{ source: Icon.Coins, tintColor: Color.SecondaryText }}
          title="Total Charged"
          subtitle={runs}
          accessories={[
            ...(replay ? [{ tag: { value: "Replay", color: Color.Purple }, tooltip: "Nothing was charged now" }] : []),
            { tag: { value: total.value, color: Color[total.tint] }, tooltip: "As reported by Monid" },
          ]}
        />
      </List.Section>
    </List>
  );
}

/** A request with one run keeps the single receipt. Several runs show them all with the total. */
export function RequestReceipts(props: { receipts: Receipt[]; runs?: Parameters<typeof receiptLines>[1] }) {
  const lines = receiptLines(props.receipts, props.runs);
  if (lines.length === 1) return <ReceiptView receipt={lines[0].receipt} look={lines[0].look} />;
  return <ReceiptListView lines={lines} />;
}
