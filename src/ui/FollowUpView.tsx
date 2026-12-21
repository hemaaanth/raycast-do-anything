import { Action, ActionPanel, Color, Icon, List } from "@raycast/api";
import { useState } from "react";
import { filterSuggestions, turnMarkdown, type Look, type Suggestion, type Turn } from "./followUp";

export interface FollowUpListProps {
  /** The current answer's screen title. */
  title: string;
  /** The current answer as Markdown, for the detail pane. */
  markdown: string;
  suggestions: Suggestion[];
  turns: Turn[];
  text: string;
  onTextChange(text: string): void;
  onSubmit(text: string): void;
}

function icon({ icon, tint }: Look) {
  return { source: Icon[icon as keyof typeof Icon] ?? Icon.Stars, tintColor: Color[tint as keyof typeof Color] };
}

/**
 * The thread screen for the next question. The search bar is the input and ↵ sends it.
 * The detail pane shows the answer the question refers to.
 */
export function FollowUpList(props: FollowUpListProps) {
  const { title, markdown, turns, text, onTextChange, onSubmit } = props;
  const typed = text.trim();
  const suggestions = filterSuggestions(props.suggestions, typed);
  const current = turnMarkdown(turns[turns.length - 1] ?? { id: "", request: title, current: true }, markdown);
  const askTyped = typed ? <Action title="Ask" icon={Icon.ArrowRight} onAction={() => onSubmit(typed)} /> : null;

  return (
    <List
      navigationTitle="Follow-Up"
      searchBarPlaceholder={`Ask a follow-up about ${title}`}
      searchText={text}
      onSearchTextChange={onTextChange}
      filtering={false}
      isShowingDetail
      selectedItemId={typed ? "ask" : "turn-current"}
    >
      <List.EmptyView icon={Icon.SpeechBubble} title="Type a follow-up, then press ↵" />
      {typed ? (
        <List.Item
          id="ask"
          title={typed}
          icon={{ source: Icon.ArrowUpCircleFilled, tintColor: Color.Blue }}
          detail={<List.Item.Detail markdown={current} />}
          actions={<ActionPanel>{askTyped}</ActionPanel>}
        />
      ) : null}
      {suggestions.length ? (
        <List.Section title="Suggested">
          {suggestions.map((suggestion) => (
            <List.Item
              key={suggestion.id}
              id={suggestion.id}
              title={suggestion.text}
              icon={icon(suggestion)}
              detail={<List.Item.Detail markdown={current} />}
              actions={
                <ActionPanel>
                  <Action title="Ask" icon={Icon.ArrowRight} onAction={() => onSubmit(suggestion.text)} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
      {turns.length ? (
        <List.Section title="Thread">
          {turns.map((turn) => (
            <List.Item
              key={turn.id}
              id={turn.id}
              title={turn.request}
              subtitle={turn.title}
              icon={
                turn.current
                  ? { source: Icon.SpeechBubbleActive, tintColor: Color.Purple }
                  : { source: Icon.SpeechBubble, tintColor: Color.SecondaryText }
              }
              detail={<List.Item.Detail markdown={turnMarkdown(turn, markdown)} />}
              actions={
                <ActionPanel>
                  {askTyped}
                  {turn.current ? (
                    <Action.CopyToClipboard title="Copy as Markdown" content={current} />
                  ) : (
                    <Action title="Edit and Ask Again" icon={Icon.Pencil} onAction={() => onTextChange(turn.request)} />
                  )}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
    </List>
  );
}

/** Ask Follow-Up (⌘F) on an answer opens this. Answers still open as their own full screens. */
export function FollowUpView(props: Omit<FollowUpListProps, "text" | "onTextChange">) {
  const [text, setText] = useState("");
  return <FollowUpList {...props} text={text} onTextChange={setText} />;
}
