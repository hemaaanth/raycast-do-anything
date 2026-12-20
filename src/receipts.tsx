import { List } from "@raycast/api";

export default function Command() {
  return (
    <List>
      <List.EmptyView title="No receipts yet" description="Run a tool in Do Anything to see its charge here." />
    </List>
  );
}
