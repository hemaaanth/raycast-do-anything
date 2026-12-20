import { Action, ActionPanel, Color, Icon, List } from "@raycast/api";
import type { PinRecord } from "../pins/store";
import { snapshotRows } from "./pinPlan";
import { ReceiptView } from "./ReceiptView";

/**
 * A pinned answer as it looked at its last refresh. Opening a pin never starts a paid run,
 * so when the live answer needs a confirmed run this saved copy is what the user sees.
 */
export function PinSnapshotView(props: { title: string; last: NonNullable<PinRecord["last"]>; reason?: string }) {
  const { last } = props;
  const rows = snapshotRows(last.spec);
  const latest = last.receipts.at(-1);
  const extra = latest ? (
    <Action.Push
      title="Show Receipt"
      icon={Icon.Receipt}
      shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
      target={<ReceiptView receipt={latest} />}
    />
  ) : null;
  const saved = `Saved ${new Date(last.fetchedAt).toLocaleString()}`;
  return (
    <List navigationTitle={props.title}>
      {rows.length === 0 ? (
        <List.EmptyView
          icon={Icon.Pin}
          title="Nothing saved yet"
          description={last.error ?? props.reason ?? "This pin has not refreshed yet."}
          actions={extra ? <ActionPanel>{extra}</ActionPanel> : undefined}
        />
      ) : (
        <List.Section title={props.title} subtitle={saved}>
          {rows.map((row) => (
            <List.Item
              key={row.id}
              icon={{ source: Icon.Pin, tintColor: Color.Orange }}
              title={row.title}
              subtitle={row.value}
              accessories={[
                ...(row.endsAt ? [{ date: new Date(row.endsAt), tooltip: "Ends" }] : []),
                ...(last.spec.replay ? [{ tag: { value: "Replay", color: Color.Purple } }] : []),
                { date: new Date(last.fetchedAt), tooltip: "Last refreshed" },
              ]}
              actions={
                <ActionPanel>
                  {row.url && <Action.OpenInBrowser url={row.url} />}
                  {row.value && <Action.CopyToClipboard title="Copy Value" content={row.value} />}
                  {extra}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}
