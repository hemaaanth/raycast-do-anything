import { Icon, Widget } from "@raycast/api";
import { Children, cloneElement, isValidElement, type ComponentProps } from "react";
import { formatMicros } from "../core/ledger";
import type { PinRefresh } from "../pins/refresh";
import { OpenUITile } from "../render/tile";

interface Props extends ComponentProps<typeof OpenUITile> {
  age: string;
  reason?: string;
  spend?: PinRefresh["spend"];
}

type ItemProps = Pick<Widget.Stats.Item.Props, "title" | "isStale" | "tooltip"> &
  Pick<Widget.List.Item.Props, "accessories">;

function details(...parts: (string | undefined)[]) {
  return parts.filter(Boolean).join(" · ");
}

export function PinnedTile({ age, reason, spend, ...props }: Props) {
  const cost = spend?.reportedMicros == null ? undefined : `Spent today ${formatMicros(spend.reportedMicros)}`;
  const note = details(reason, cost, spend?.hasUnreported ? "Charge pending" : undefined);
  const status = details(age, note);

  // Keep the shared renderer's values, replay labels and item actions. Add widget-only metadata to its native props.
  const tile = OpenUITile({ ...props, emptySubtitle: details(note, age) });
  if (props.error || !props.spec.items.length) return tile;

  const { kind, items } = props.spec;
  if (kind === "Status" || kind === "Timer") {
    const subtitle = kind === "Status" && items[0].value ? tile.props.subtitle : undefined;
    return cloneElement(tile, { subtitle: details(subtitle, status) });
  }
  if (kind === "Media") {
    const media = tile.props.media;
    return media ? cloneElement(tile, { media: { ...media, artist: details(media.artist, status) } }) : tile;
  }

  // A cached short chart can now render as Stats.
  const hasAccessory = kind === "List" || tile.type === Widget.Charts;
  const children = Children.map(tile.props.children, (child, index) => {
    if (index >= items.length || !isValidElement<ItemProps>(child) || child.type === Widget.EmptyState) return child;
    const first = index === 0;
    if (!first && (hasAccessory || !reason)) return child;
    if (hasAccessory) {
      return cloneElement(child, {
        accessories: [
          ...(child.props.accessories ?? []),
          { text: age, tooltip: note || undefined, icon: reason ? Icon.ExclamationMark : undefined },
        ],
      });
    }
    return cloneElement(child, {
      title: first ? details(child.props.title, age) : child.props.title,
      isStale: Boolean(reason),
      tooltip: note || undefined,
    });
  });
  return cloneElement(tile, undefined, children);
}
