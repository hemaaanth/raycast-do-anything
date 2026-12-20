import { Widget } from "@raycast/api";

export default function PinnedAnswer() {
  return (
    <Widget.List isLoading={false}>
      <Widget.EmptyState title="No pinned answer" subtitle="Pin an answer to slot 2 in Do Anything." />
    </Widget.List>
  );
}
