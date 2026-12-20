import { Action, ActionPanel, Color, Detail, Icon, Keyboard, openExtensionPreferences } from "@raycast/api";
import type { ToolDescriptor, ToolInput } from "../core/contracts";
import type { Budget } from "./useBudget";
import { actionSentence, escapeMarkdown, inputRows, toolId, type PriceBlock } from "./wording";

export type RunnablePrice = Exclude<PriceBlock, { kind: "unsupported" }>;

export interface ConfirmProps {
  tool: ToolDescriptor;
  input: ToolInput;
  price: RunnablePrice;
  isSend: boolean;
  recipient?: string;
  replay: boolean;
  running: boolean;
  budget: Budget;
  /** Replay sessions confirm a recorded run. A live run_tool in Replay cannot run at all. */
  canRun?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function confirmMarkdown(
  p: Pick<ConfirmProps, "tool" | "input" | "isSend" | "recipient" | "running" | "price">,
) {
  const rows = inputRows(p.input);
  const lines = [`## ${escapeMarkdown(actionSentence(p.tool, p.input, p))}`, ""];
  if (p.running) lines.push("*Running. Keep this window open until the receipt appears.*", "");
  lines.push(`**${escapeMarkdown(p.price.title)}**`, "", escapeMarkdown(p.price.detail), "");
  if (rows.length) {
    lines.push("### What will be sent", "", "| Field | Value |", "| --- | --- |");
    for (const row of rows) lines.push(`| ${escapeMarkdown(row.label)} | ${escapeMarkdown(row.value) || "—"} |`);
  } else lines.push("No input is sent.");
  return lines.join("\n");
}

export function ConfirmView(props: ConfirmProps) {
  const { tool, price, budget, replay, running, isSend, recipient } = props;
  const canRun = props.canRun ?? true;
  const notes = Array.isArray(tool.price?.notes)
    ? tool.price.notes.filter((n): n is string => typeof n === "string")
    : [];
  return (
    <Detail
      navigationTitle={(replay ? "Replay · " : "") + (running ? "Running…" : "Confirm and Run")}
      isLoading={running}
      markdown={confirmMarkdown(props)}
      metadata={
        <Detail.Metadata>
          {replay ? (
            <Detail.Metadata.TagList title="Mode">
              <Detail.Metadata.TagList.Item text="Replay" color={Color.Purple} />
            </Detail.Metadata.TagList>
          ) : null}
          <Detail.Metadata.Label
            title={price.kind === "exact" ? "Exact Price" : "Estimated Price"}
            text={price.title.replace(/^(Exact|Estimated) price: /, "")}
          />
          <Detail.Metadata.Label
            title="Run Cap"
            text={price.confirmTitle.replace(/^Confirm and Run \((.*)\)$/, "$1")}
          />
          {notes.map((note, i) => (
            <Detail.Metadata.Label key={i} title={i === 0 ? "Monid Note" : ""} text={note} />
          ))}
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
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Wallet" text={budget.wallet} />
          <Detail.Metadata.Label title="Spent Today" text={budget.spentToday} />
          <Detail.Metadata.Label title="Daily Limit" text={budget.dailyCap} />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          {running ? null : canRun ? (
            <Action
              title={replay ? price.confirmTitle.replace("Confirm and Run", "Confirm Replay") : price.confirmTitle}
              icon={Icon.CheckCircle}
              onAction={props.onConfirm}
            />
          ) : (
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
          )}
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
