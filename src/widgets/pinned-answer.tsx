import { Action, ActionPanel, Icon, LaunchType, Widget, getPreferenceValues, launchCommand } from "@raycast/api";
import { useEffect, useState } from "react";
import { parseUsd } from "../core/ledger";
import { createQueryRunner, MonidClient, type PinApproval } from "../core/monid";
import { getMonidApiKey, raycastKV } from "../core/storage/raycast";
import { refreshPin, type PinRefresh } from "../pins/refresh";
import type { PinSlot } from "../pins/store";
import { displayText } from "../render/values";
import { PinnedTile } from "./pinned-tile";

function makeQueryRunner(pin: PinApproval) {
  const { dailySpendCapUsd } = getPreferenceValues<{ dailySpendCapUsd?: string }>();
  const apiKey = getMonidApiKey();
  if (!apiKey) throw new Error("Connect Monid in Do Anything.");
  return createQueryRunner({
    client: new MonidClient({ apiKey }),
    kv: raycastKV,
    dailyCapMicros: parseUsd(dailySpendCapUsd),
    pin,
  });
}

function age(fetchedAt: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - fetchedAt) / 60_000));
  if (minutes === 0) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

export function PinnedAnswer({ slot }: { slot: PinSlot }) {
  const [result, setResult] = useState<PinRefresh>({});
  const [isLoading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    // Raycast runs previews with the same launch context as installed widgets.
    void refreshPin(slot, {
      kv: raycastKV,
      makeQueryRunner,
      mode: "widget-refresh",
      signal: controller.signal,
      onCached: (pin) => setResult({ pin }),
    }).then((next) => {
      if (controller.signal.aborted) return;
      setResult(next);
      setLoading(false);
    });
    return () => controller.abort();
  }, [slot]);

  const { pin, error, spend } = result;
  const actions = pin ? (
    <ActionPanel>
      <Action
        title="Open in Do Anything"
        icon={Icon.ArrowRight}
        onAction={() =>
          launchCommand({ name: "do-anything", type: LaunchType.UserInitiated, context: { pinId: pin.id } })
        }
      />
    </ActionPanel>
  ) : undefined;

  if (!pin?.last) {
    return (
      <Widget.List isLoading={isLoading} actions={actions}>
        <Widget.EmptyState
          title={displayText(pin?.title) || "No pinned answer"}
          subtitle={
            pin
              ? displayText(error) || "Waiting for the first result."
              : `Pin an answer to slot ${slot} in Do Anything.`
          }
        />
      </Widget.List>
    );
  }

  const reason = error?.includes("price changed")
    ? "Price changed. Open to approve again."
    : error?.includes("daily spending limit")
      ? "Daily limit reached."
      : error;
  return (
    <PinnedTile
      spec={pin.last.spec}
      actions={actions}
      isLoading={isLoading}
      error={pin.last.spec.items.length ? undefined : error}
      age={age(pin.last.fetchedAt)}
      reason={reason}
      spend={spend}
    />
  );
}
