import { Action, ActionPanel, Color, Detail, Icon, Keyboard, List, useNavigation } from "@raycast/api";
import type { ToolDescriptor, ToolInput } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { scriptFence } from "./script";
import {
  batchHeading,
  batchRunTitle,
  batchTag,
  callsText,
  confirmHeading,
  inputFacts,
  messagePreview,
  priceTag,
  runLabel,
  runLooks,
  runTitle,
  scriptHeading,
  scriptRunTitle,
  toolLook,
} from "./tools";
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

/** A price the UI may run. `maxCalls` is set for a script tool that may run more than once; then `maxCostMicros` is its cap for all calls. */
export type RunnablePrice = Exclude<PriceBlock, { kind: "unsupported" }> & { maxCalls?: number };

export interface ConfirmProps {
  tool: ToolDescriptor;
  input: ToolInput;
  price: RunnablePrice;
  isSend: boolean;
  recipient?: string;
  budget: Budget;
  onConfirm: () => void;
  onCancel: () => void;
  /** The model's short reason for this run. It becomes the row's title. */
  purpose?: string;
  /** Inspect Details from a batch: its ↵ runs the whole batch, so it carries the batch's title. */
  runLabel?: string;
}

/** The price notes Monid sent with the tool, as plain strings. */
export function priceNotes(tool: ConfirmProps["tool"]) {
  const notes = tool.price?.notes;
  return Array.isArray(notes) ? notes.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
}

/** The price tag tooltip: Monid's notes, and for an estimate the sentence that it is not a hard limit. */
export function priceTooltip(price: RunnablePrice, tool: ConfirmProps["tool"]) {
  const calls = (price.maxCalls ?? 1) > 1 ? [`Up to ${price.maxCalls} calls`] : [];
  return [price.title, ...calls, ...(price.kind === "estimate" ? [price.detail] : []), ...priceNotes(tool)].join("\n");
}

/** One quiet line under the title: what today already cost and the limit. */
export function budgetLine(budget: Budget) {
  if (budget.dailyCap.startsWith("$")) return `Today ${budget.spentToday} of ${budget.dailyCap}`;
  return `Wallet ${budget.wallet}`;
}

/** Everything the run will do, in full: the body of Inspect Details. */
export function confirmMarkdown(p: Pick<ConfirmProps, "tool" | "input" | "isSend" | "recipient" | "price">) {
  const rows = inputRows(p.input);
  const messages = messageRows(p.input);
  const lines = [`## ${escapeMarkdown(actionSentence(p.tool, p.input, p))}`, ""];
  lines.push(`**${escapeMarkdown(p.price.title)}**`, "", escapeMarkdown(p.price.detail), "");
  // Monid's price notes go in the body, not in metadata labels: Raycast cuts long label text in the middle.
  const notes = priceNotes(p.tool);
  if (notes.length) lines.push(...notes.map((note) => `- ${escapeMarkdown(note)}`), "");
  if (rows.length) {
    lines.push("### What will be sent", "", "| Field | Value |", "| --- | --- |");
    for (const row of rows)
      lines.push(`| ${escapeMarkdown(row.label)} | ${escapeMarkdown(truncate(row.value, 280)) || "(empty)"} |`);
  } else if (!messages.length) lines.push("No input is sent.");
  // The whole message, line breaks kept, so the user reads exactly what will be sent.
  for (const message of messages) lines.push("", `### ${escapeMarkdown(message.label)}`, "", quoteBlock(message.value));
  return lines.join("\n");
}

/** One calm screen: the tool with its icon and price, and for a send who receives it. ↵ runs it. */
export function ConfirmView(props: ConfirmProps) {
  const { tool, price, budget, isSend, recipient, input } = props;
  const look = toolLook(tool, props.purpose);
  const label = runLabel({ tool, purpose: props.purpose, isSend });
  const run = runTitle(price, tool, isSend);
  const facts = inputFacts(input);
  const preview = messagePreview(input);
  const actions = (
    <ActionPanel>
      <Action title={run} icon={Icon.CheckCircle} onAction={props.onConfirm} />
      <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
      <ActionPanel.Section>
        <Action.Push
          title="Inspect Details"
          icon={Icon.Eye}
          shortcut={{ modifiers: ["cmd"], key: "i" }}
          target={<ConfirmDetails {...props} />}
        />
        <Action.Push
          title="Show Raw Input"
          icon={Icon.Code}
          shortcut={{ modifiers: ["cmd"], key: "j" }}
          target={
            <Detail navigationTitle="Raw Input" markdown={"```json\n" + JSON.stringify(input, null, 2) + "\n```"} />
          }
        />
        <Action.CopyToClipboard
          title="Copy Input as JSON"
          content={JSON.stringify(input, null, 2)}
          shortcut={Keyboard.Shortcut.Common.Copy}
        />
      </ActionPanel.Section>
    </ActionPanel>
  );
  return (
    <List
      navigationTitle="Confirm"
      filtering={false}
      searchBarPlaceholder={isSend ? "Press ↵ to send, Esc to cancel" : "Press ↵ to run, Esc to cancel"}
      actions={actions}
    >
      <List.Section title={confirmHeading(tool, isSend)} subtitle={budgetLine(budget)}>
        <List.Item
          id="tool"
          icon={{ source: Icon[look.icon], tintColor: Color[look.tint] }}
          title={label.title}
          subtitle={label.subtitle}
          accessories={[
            ...(facts.length && !isSend ? [{ text: facts[0], tooltip: facts.join(", ") }] : []),
            {
              tag: { value: priceTag(price), color: price.kind === "exact" ? Color.Green : Color.Orange },
              tooltip: priceTooltip(price, tool),
            },
          ]}
          actions={actions}
        />
        {isSend ? (
          <List.Item
            id="recipient"
            icon={{ source: Icon.Person, tintColor: Color.Green }}
            title={recipient ? `To ${recipient} (you)` : "To You"}
            subtitle={preview}
            accessories={
              messageRows(input).length
                ? [{ text: "Full Message ⌘I", tooltip: "Inspect Details shows the full message" }]
                : []
            }
            actions={actions}
          />
        ) : null}
      </List.Section>
    </List>
  );
}

/** One tool in a batch, with the price the agent will cap it at. */
export interface BatchItem {
  id: string;
  tool: ToolDescriptor;
  input: ToolInput;
  purpose?: string;
  price: RunnablePrice;
}

export interface BatchConfirmProps {
  items: BatchItem[];
  /** The batch's total cap, from the event. Never summed here. */
  totalMicros: number;
  budget: Budget;
  /** Set for a script: the rows are its tools, each with its cap for all calls. `body` is the script text, if reported. */
  script?: { body?: string };
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Several tools behind one decision. One row per tool, its price as a tag, the total in the section title.
 * ↵ runs them all, once. ⌘I opens one tool's full details.
 */
export function BatchConfirmView(props: BatchConfirmProps) {
  const { items, totalMicros, budget } = props;
  const estimate = items.some((item) => item.price.kind === "estimate");
  const script = props.script;
  const run = script ? scriptRunTitle(totalMicros) : batchRunTitle(items.length, totalMicros, estimate);
  const heading = script ? scriptHeading(items.length, totalMicros) : batchHeading(items.length, totalMicros, estimate);
  const looks = runLooks(items);
  const showScript = script ? (
    <Action.Push
      title="Show Script"
      icon={Icon.Code}
      shortcut={{ modifiers: ["cmd", "shift"], key: "t" }}
      target={<ScriptDetail items={items} body={script.body} total={heading.subtitle} />}
    />
  ) : null;
  return (
    <List
      navigationTitle="Confirm"
      filtering={false}
      searchBarPlaceholder={
        script ? "Press ↵ to run the script, Esc to cancel" : `Press ↵ to run ${items.length} tools, Esc to cancel`
      }
    >
      <List.Section title={heading.title} subtitle={heading.subtitle}>
        {items.map((item, index) => {
          const look = looks[index];
          const label = runLabel(item);
          const tag = batchTag(item.price);
          const calls = callsText(item.price);
          const details: ConfirmProps = {
            tool: item.tool,
            input: item.input,
            price: item.price,
            isSend: false,
            purpose: item.purpose,
            budget,
            onConfirm: props.onConfirm,
            onCancel: props.onCancel,
            runLabel: run,
          };
          return (
            <List.Item
              key={item.id}
              id={item.id}
              icon={{ source: Icon[look.icon], tintColor: Color[look.tint] }}
              title={label.title}
              subtitle={label.subtitle}
              accessories={[
                { tag: { value: tag.value, color: Color[tag.tint] }, tooltip: priceTooltip(item.price, item.tool) },
                ...(calls ? [{ text: { value: calls, color: Color.SecondaryText } }] : []),
              ]}
              actions={
                <ActionPanel>
                  <Action title={run} icon={Icon.CheckCircle} onAction={props.onConfirm} />
                  <Action.Push
                    title="Inspect Details"
                    icon={Icon.Eye}
                    shortcut={{ modifiers: ["cmd"], key: "i" }}
                    target={<ConfirmDetails {...details} />}
                  />
                  {showScript}
                  <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
      <List.Section title={budget.dailyCap.startsWith("$") ? "Daily Limit" : "Wallet"}>
        <List.Item
          id="budget"
          icon={{ source: Icon.Gauge, tintColor: Color.SecondaryText }}
          title={budget.dailyCap.startsWith("$") ? "Spent Today" : "Wallet"}
          accessories={[
            {
              text: budget.dailyCap.startsWith("$") ? `${budget.spentToday} of ${budget.dailyCap}` : budget.wallet,
            },
          ]}
          actions={
            <ActionPanel>
              <Action title={run} icon={Icon.CheckCircle} onAction={props.onConfirm} />
              {showScript}
              <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
            </ActionPanel>
          }
        />
      </List.Section>
    </List>
  );
}

/** ⌘⇧T on a script's Confirm: the script text, and each tool's call limit and cap. Read-only. */
export function ScriptDetail(props: { items: BatchItem[]; body?: string; total: string }) {
  const markdown = props.body ? scriptFence(props.body) : "The script text was not reported.";
  return (
    <Detail
      navigationTitle="Script"
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          {props.items.map((item) => {
            const calls = item.price.maxCalls ?? 1;
            const label = runLabel(item);
            return (
              <Detail.Metadata.TagList key={item.id} title={label.title}>
                <Detail.Metadata.TagList.Item text={calls === 1 ? "1 call" : `Up to ${calls} calls`} />
                <Detail.Metadata.TagList.Item text={`${item.price.short} per call`} />
                {calls > 1 ? (
                  <Detail.Metadata.TagList.Item text={`Cap ${formatMicros(item.price.maxCostMicros)}`} />
                ) : null}
              </Detail.Metadata.TagList>
            );
          })}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Total" text={props.total} />
        </Detail.Metadata>
      }
    />
  );
}

/** ⌘I: the full picture. Every input row, the whole message, Monid's notes and the budget. */
function ConfirmDetails(props: ConfirmProps) {
  const { pop } = useNavigation();
  const { tool, price, budget, isSend, recipient } = props;
  const subject = subjectOf(props.input);
  return (
    <Detail
      navigationTitle="Details"
      markdown={confirmMarkdown(props)}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label
            title={price.kind === "exact" ? "Exact Price" : "Estimated Price"}
            text={price.short}
          />
          {/* An estimate is not a hard limit, so only an exact price shows a run cap. */}
          {price.kind === "exact" ? (
            <Detail.Metadata.Label
              title="Run Cap"
              text={(price.maxCalls ?? 1) > 1 ? formatMicros(price.maxCostMicros) : price.short}
            />
          ) : null}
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
          <Action
            title={props.runLabel ?? runTitle(price, tool, isSend)}
            icon={Icon.CheckCircle}
            onAction={() => {
              pop();
              props.onConfirm();
            }}
          />
          <Action title="Back" icon={Icon.ArrowLeft} onAction={pop} />
        </ActionPanel>
      }
    />
  );
}
