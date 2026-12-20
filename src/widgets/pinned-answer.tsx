import { Action, ActionPanel, Icon, LaunchType, Widget, getPreferenceValues, launchCommand } from "@raycast/api";
import { useEffect, useState } from "react";
import { formatMicros, parseUsd } from "../core/ledger";
import { createQueryRunner, MonidClient, type PinApproval } from "../core/monid";
import { getMonidApiKey, raycastKV } from "../core/storage/raycast";
import { refreshPin, type PinRefresh } from "../pins/refresh";
import type { PinSlot } from "../pins/store";
import type { WidgetSpec } from "../render/spec";
import { OpenUITile } from "../render/tile";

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
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

function withFreshness(spec: WidgetSpec, freshness: string): WidgetSpec {
  const [first, ...rest] = spec.items;
  if (!first) return spec;
  const withAge =
    spec.kind === "List" || spec.kind === "Status"
      ? { ...first, value: [first.value, freshness].filter(Boolean).join(" · ") }
      : { ...first, title: `${freshness} · ${first.title}` };
  if (spec.kind === "Media" && first.media) {
    withAge.media = { ...first.media, title: withAge.title };
  }
  return { ...spec, items: [withAge, ...rest] };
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
      onCached: (pin) => setResult({ pin, error: pin?.last?.error }),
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
          title={pin?.title ?? "No pinned answer"}
          subtitle={pin ? (error ?? "Waiting for the first result.") : `Pin an answer to slot ${slot} in Do Anything.`}
        />
      </Widget.List>
    );
  }

  const reason = error?.includes("price changed")
    ? "Price changed. Open to approve again."
    : error?.includes("daily spending limit")
      ? "Daily limit reached."
      : error;
  const cost = spend && `Today ${formatMicros(spend.reportedMicros)}`;
  const freshness = [
    reason,
    age(pin.last.fetchedAt),
    cost,
    spend?.hasUnreported && spend.reportedMicros !== null && "Some charges not reported",
  ]
    .filter(Boolean)
    .join(" · ");
  const spec = withFreshness(pin.last.spec, freshness);
  return (
    <OpenUITile
      spec={spec}
      actions={actions}
      isLoading={isLoading}
      error={spec.items.length ? undefined : error}
      emptySubtitle={freshness}
    />
  );
}
