import { Fragment } from "react";
import { Action, ActionPanel, Detail, Icon, type Form, type Keyboard } from "@raycast/api";
import type { ElementNode } from "@openuidev/lang-core";
import type { ActionIntent, ToolInput } from "../core/contracts";
import { formatMicros } from "../core/ledger/money";
import type { EvaluatedProgram } from "../openui";
import { sanitizeMarkdown } from "./markdown";
import { link, record, text } from "./values";

export interface ScreenProps {
  program: EvaluatedProgram;
  onIntent: (intent: ActionIntent) => void;
  isLoading?: boolean;
  error?: string;
  appActions?: React.ReactNode;
}

function intent({ typeName, props }: ElementNode): ActionIntent | undefined {
  switch (typeName) {
    case "Copy":
      if (text(props.text)) return { type: "copy", text: text(props.text) };
      break;
    case "Open": {
      const url = link(props.url);
      if (url) return { type: "open_url", url };
      break;
    }
    case "FollowUp":
      if (text(props.text)) return { type: "follow_up", text: text(props.text) };
      break;
    case "Pin":
      return { type: "pin" };
    case "RunTool": {
      const tool = text(props.tool);
      const split = tool.indexOf("/");
      if (split > 0 && split < tool.length - 1 && record(props.input))
        return { type: "run_tool", provider: tool.slice(0, split), endpoint: tool.slice(split), input: props.input };
    }
  }
}

export function fieldPath(id: string) {
  const parts = id.split(".");
  if (
    parts.length <= 8 &&
    parts.every((k) => /^[\w-]+$/.test(k) && !["__proto__", "prototype", "constructor"].includes(k))
  )
    return parts;
}
function submit(input: ToolInput, values: Form.Values) {
  const result = structuredClone(input);
  for (const [id, value] of Object.entries(values)) {
    const path = fieldPath(id);
    if (!path) continue;
    let obj = result;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(obj, key) || !record(obj[key])) obj[key] = {};
      obj = obj[key] as ToolInput;
    }
    obj[path.at(-1)!] = value instanceof Date ? value.toISOString() : value;
  }
  return result;
}

function provenance({ dataSources, replay }: EvaluatedProgram) {
  const notes = dataSources.map(({ tool, fetchedAt, fromCache, receipt }) => {
    const source = replay || receipt?.source === "replay" ? "Replay" : fromCache ? "Cached" : "Live";
    return "## " + tool + "\n\n" + source + " · " + new Date(fetchedAt).toLocaleString();
  });
  return (
    <Detail
      navigationTitle={replay ? "Replay · Source and Cost" : "Source and Cost"}
      markdown={sanitizeMarkdown(
        notes.join("\n\n---\n\n") || (replay ? "Replay · No tool result" : "No tool result yet"),
      )}
      metadata={
        dataSources.length ? (
          <Detail.Metadata>
            {dataSources.map(({ tool, receipt }, index) => (
              <Fragment key={index}>
                {index > 0 && <Detail.Metadata.Separator />}
                <Detail.Metadata.Label title="Tool" text={tool} />
                <Detail.Metadata.Label title="Reported cost" text={formatMicros(receipt?.reportedCostMicros ?? null)} />
                {receipt && <Detail.Metadata.Label title="Status" text={receipt.status} />}
                {receipt && <Detail.Metadata.Label title="Run ID" text={receipt.runId} />}
              </Fragment>
            ))}
          </Detail.Metadata>
        ) : undefined
      }
    />
  );
}

export function panel(
  { program, onIntent, isLoading, error, appActions }: ScreenProps,
  nodes: ElementNode[],
  fallback?: ActionIntent,
) {
  const items = error || isLoading || program.isLoading ? [] : nodes.map(intent).filter((i) => i !== undefined);
  if (!items.length && fallback && !(error || isLoading || program.isLoading)) items.push(fallback);
  const labels = {
    open_url: ["Open in Browser", Icon.Globe],
    copy: ["Copy", Icon.Clipboard],
    run_tool: ["Review Tool Run", Icon.ArrowRight],
    follow_up: ["Follow Up", Icon.QuestionMarkCircle],
    pin: ["Pin to Root Search", Icon.Pin],
  } as const;
  const shortcut = (n: number): Keyboard.Shortcut | undefined =>
    n === 1 ? { modifiers: ["cmd"], key: "return" } : undefined;
  return (
    <ActionPanel>
      <ActionPanel.Section>
        {items.map((i, n) => {
          const [title, icon] = labels[i.type];
          const shared = { title, icon, shortcut: shortcut(n) };
          if (i.type === "run_tool" && program.root?.typeName === "Form")
            return (
              <Action.SubmitForm
                key={n}
                {...shared}
                onSubmit={(values) => onIntent({ ...i, input: submit(i.input, values) })}
              />
            );
          return <Action key={n} {...shared} onAction={() => onIntent(i)} />;
        })}
        <Action.Push
          title="Show Source and Cost"
          icon={Icon.Receipt}
          shortcut={shortcut(items.length)}
          target={provenance(program)}
        />
      </ActionPanel.Section>
      {appActions && <ActionPanel.Section>{appActions}</ActionPanel.Section>}
    </ActionPanel>
  );
}
