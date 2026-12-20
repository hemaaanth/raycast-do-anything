import { List } from "@raycast/api";

export default function Command() {
  return (
    <List searchBarPlaceholder="What would you like to do?">
      <List.EmptyView title="Ask a question" description="Type a request or select text in another app." />
    </List>
  );
}
