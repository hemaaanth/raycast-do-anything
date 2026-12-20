import { Action, ActionPanel, Color, Icon, List, openExtensionPreferences } from "@raycast/api";
import { useEffect, useState } from "react";
import { dailyLimitCopy } from "./errors";
import type { Services } from "./services";

/**
 * Shown when a run would pass today's spend limit, before Confirm or after the spend guard refused it.
 * "Used" is the ledger's committed total: the same number the spend guard checks.
 */
export function DailyLimitView(props: { services: Services; committedMicros?: number; onCancel?: () => void }) {
  const { services } = props;
  const [committed, setCommitted] = useState(props.committedMicros);
  useEffect(() => {
    if (props.committedMicros !== undefined) return;
    let live = true;
    services.ledger
      .committedToday()
      .then((micros) => live && setCommitted(micros))
      .catch(() => live && setCommitted(undefined));
    return () => {
      live = false;
    };
  }, [services, props.committedMicros]);
  return (
    <List navigationTitle="Daily Spend Limit">
      <List.EmptyView
        icon={{ source: Icon.Gauge, tintColor: Color.Orange }}
        title="Daily Spend Limit Reached"
        description={
          committed === undefined
            ? "This run would pass your daily limit. Raise the limit in preferences or try tomorrow."
            : dailyLimitCopy(committed, services.dailyCapMicros)
        }
        actions={
          <ActionPanel>
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            {props.onCancel && <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />}
          </ActionPanel>
        }
      />
    </List>
  );
}
