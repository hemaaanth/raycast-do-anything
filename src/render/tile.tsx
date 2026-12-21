import { Action, ActionPanel, Widget } from "@raycast/api";
import type { ReactElement } from "react";
import { displayValue, scalar, scheduleText, splitTitle } from "./format";
import { image, tint } from "./visual";
import { displayText, link } from "./values";
import { withChartValues, type WidgetSpec } from "./spec";

interface Props {
  spec: WidgetSpec;
  actions?: ReactElement;
  error?: string;
  emptySubtitle?: string;
  isLoading?: boolean;
}

export function OpenUITile({ spec, actions, error, emptySubtitle = error, isLoading = spec.isLoading }: Props) {
  spec = withChartValues(spec);
  const label = (title: string) => (spec.replay ? "[Replay] " : "") + displayText(scheduleText(title));
  const shared = { actions, isLoading };
  const entries = error
    ? []
    : spec.items.filter((item) => scalar(item.title) && (spec.kind !== "Stats" || scalar(item.value))).slice(0, 12);
  const first = entries[0];
  const emptyTitle = label(error ? "Couldn’t refresh" : "No results");
  const empty = <Widget.EmptyState title={emptyTitle} subtitle={displayText(emptySubtitle) || undefined} />;
  const props = entries.map(({ title, id, url }) => ({
    id,
    title: label(title),
    actions:
      url && link(url) && !spec.replay ? (
        <ActionPanel>
          <Action.OpenInBrowser url={url} />
        </ActionPanel>
      ) : undefined,
  }));
  switch (spec.kind) {
    case "Stats":
      return (
        <Widget.Stats {...shared}>
          {entries.map((i, n) => (
            <Widget.Stats.Item key={i.id} {...props[n]} value={displayValue(i.value)} />
          ))}
          {empty}
        </Widget.Stats>
      );
    case "Gauges":
      return (
        <Widget.Gauges {...shared}>
          {entries.map((i, n) => (
            <Widget.Gauges.Item key={i.id} {...props[n]} fraction={i.fraction} />
          ))}
          {empty}
        </Widget.Gauges>
      );
    case "Charts":
      return (
        <Widget.Charts {...shared}>
          {entries.map((i, n) => (
            <Widget.Charts.Item key={i.id} {...props[n]} points={i.points ?? []} accessories={[{ text: i.value }]} />
          ))}
          {empty}
        </Widget.Charts>
      );
    case "List":
      return (
        <Widget.List {...shared} layout="rows">
          {entries.map((i, n) => {
            const value = displayValue(i.value);
            const color = tint(i.color);
            const [title, subtitle] = splitTitle(i.title, color ? undefined : value);
            return (
              <Widget.List.Item
                key={i.id}
                {...props[n]}
                icon={image(i.icon)}
                title={label(title)}
                subtitle={displayText(subtitle) || undefined}
                accessories={color && value ? [{ text: { value, color } }] : undefined}
              />
            );
          })}
          {empty}
        </Widget.List>
      );
    case "Timer":
      return (
        <Widget.Timer {...shared} title={first ? label(first.title) : emptyTitle} endsAt={first?.endsAt}>
          {empty}
        </Widget.Timer>
      );
    case "Media":
      return (
        <Widget.Media
          {...shared}
          media={
            first?.media
              ? { ...first.media, title: label(first.title), artist: displayText(first.media.artist) || undefined }
              : undefined
          }
        >
          {empty}
        </Widget.Media>
      );
    case "Status":
      return (
        <Widget.Status
          {...shared}
          title={first ? label(first.title) : emptyTitle}
          subtitle={displayText(first?.value) || displayText(emptySubtitle) || undefined}
        />
      );
  }
}
