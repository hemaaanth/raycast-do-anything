import { Action, ActionPanel, Color, Detail, Icon, Keyboard } from "@raycast/api";
import type { ToolDescriptor, ToolInput } from "../core/contracts";
import type { Budget } from "./useBudget";
import {
  actionSentence,
  escapeMarkdown,
  inputRows,
  messageRows,
  quoteBlock,
  subjectOf,
  toolId,
  truncate,
  type PriceBlock,
} from "./wording";

export type RunnablePrice = Exclude<PriceBlock, { kind: "unsupported" }>;

export interface ConfirmProps {
  tool: ToolDescriptor;
  input: ToolInput;
  price: RunnablePrice;
  isSend: boolean;
  recipient?: string;
  running: boolean;
  budget: Budget;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The price notes Monid sent with the tool, as plain strings. */
export function priceNotes(tool: ConfirmProps["tool"]) {
  const notes = tool.price?.notes;
  return Array.isArray(notes) ? notes.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
}

export function confirmMarkdown(
  p: Pick<ConfirmProps, "tool" | "input" | "isSend" | "recipient" | "running" | "price">,
) {
  const rows = inputRows(p.input);
  const messages = messageRows(p.input);
  const lines = [`## ${escapeMarkdown(actionSentence(p.tool, p.input, p))}`, ""];
  if (p.running) lines.push("*Running. Keep this window open until the receipt appears.*", "");
  lines.push(`**${escapeMarkdown(p.price.title)}**`, "", escapeMarkdown(p.price.detail), "");
  // Monid's price notes go in the body, not in metadata labels: Raycast cuts long label text in the middle.
  const notes = priceNotes(p.tool);
  if (notes.length) lines.push(...notes.map((note) => `- ${escapeMarkdown(note)}`), "");
  if (rows.length) {
    lines.push("### What will be sent", "", "| Field | Value |", "| --- | --- |");
    for (const row of rows)
      lines.push(`| ${escapeMarkdown(row.label)} | ${escapeMarkdown(truncate(row.value, 280)) || "—"} |`);
  } else if (!messages.length) lines.push("No input is sent.");
  // The whole message, line breaks kept, so the user reads exactly what will be sent.
  for (const message of messages) lines.push("", `### ${escapeMarkdown(message.label)}`, "", quoteBlock(message.value));
  return lines.join("\n");
}

export function ConfirmView(props: ConfirmProps) {
  const { tool, price, budget, running, isSend, recipient } = props;
  const subject = subjectOf(props.input);
  return (
    <Detail
      navigationTitle={running ? "Running…" : "Confirm and Run"}
      isLoading={running}
      markdown={confirmMarkdown(props)}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label
            title={price.kind === "exact" ? "Exact Price" : "Estimated Price"}
            text={price.short}
          />
          {/* An estimate is not a hard limit, so only an exact price shows a run cap. */}
          {price.kind === "exact" ? <Detail.Metadata.Label title="Run Cap" text={price.short} /> : null}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Tool" text={toolId(tool)} />
          <Detail.Metadata.Label title="Provider" text={tool.provider} />
          {isSend ? (
            <Detail.Metadata.Label
              title="Recipient"
              text={recipient ? `${recipient} (you)` : "You"}
              icon={{ source: Icon.Person, tintColor: Color.Green }}
            />
          ) : null}
          {subject ? <Detail.Metadata.Label title="Subject" text={subject} /> : null}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Wallet" text={budget.wallet} />
          <Detail.Metadata.Label title="Spent Today" text={budget.spentToday} />
          <Detail.Metadata.Label title="Daily Limit" text={budget.dailyCap} />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          {running ? null : <Action title={price.confirmTitle} icon={Icon.CheckCircle} onAction={props.onConfirm} />}
          {running ? null : <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />}
          <ActionPanel.Section>
            <Action.Push
              title="Show Raw Input"
              icon={Icon.Code}
              shortcut={{ modifiers: ["cmd"], key: "j" }}
              target={
                <Detail
                  navigationTitle="Raw Input"
                  markdown={"```json\n" + JSON.stringify(props.input, null, 2) + "\n```"}
                />
              }
            />
            <Action.CopyToClipboard
              title="Copy Input as JSON"
              content={JSON.stringify(props.input, null, 2)}
              shortcut={Keyboard.Shortcut.Common.Copy}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
