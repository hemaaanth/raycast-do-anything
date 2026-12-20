import { Action, ActionPanel, Color, Detail, Icon, Keyboard, List, type Image } from "@raycast/api";
import type { ReactNode } from "react";
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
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
  return (parts.join(" · ") || "Resource") + (action ? ` (${action})` : "");
}

function seconds(receipt: Receipt) {
  if (isPending(receipt)) return "—";
  const ms = receipt.finishedAt - receipt.startedAt;
  return ms >= 0 ? `${(ms / 1000).toFixed(1)} s` : "—";
}

/** Shared by the Receipt screen and the Receipts list detail. */
export function ReceiptMetadata({ receipt, inList }: { receipt: Receipt; inList?: boolean }) {
  const M = inList ? List.Item.Detail.Metadata : Detail.Metadata;
  const replay = receipt.source === "replay";
  return (
    <M>
      <M.TagList title="Status">
        <M.TagList.Item text={statusText[receipt.status]} color={statusColor(receipt.status)} />
        {replay ? <M.TagList.Item text="Replay" color={Color.Purple} /> : null}
      </M.TagList>
      <M.Label title="Charged" text={receiptCost(receipt)} />
      <M.Label title="Cap Sent" text={formatMicros(receipt.maxCostMicros)} />
      <M.Separator />
      <M.Label title="Tool" text={receipt.provider + receipt.endpoint} />
      <M.Label title="Provider" text={receipt.provider} />
      <M.Label title="Run ID" text={receipt.runId} />
      <M.Separator />
      <M.Label title="Started" text={clockTime(receipt.startedAt)} />
      <M.Label title="Finished" text={isPending(receipt) ? "Not yet" : clockTime(receipt.finishedAt)} />
      <M.Label title="Duration" text={seconds(receipt)} />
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

export function ReceiptView({ receipt, actions }: { receipt: Receipt; actions?: ReactNode }) {
  return (
    <Detail
      navigationTitle={(receipt.source === "replay" ? "Replay · " : "") + "Receipt"}
      markdown={receiptMarkdown(receipt)}
      metadata={<ReceiptMetadata receipt={receipt} />}
      actions={
        <ActionPanel>
          <ReceiptActions receipt={receipt}>{actions}</ReceiptActions>
        </ActionPanel>
      }
    />
  );
}
