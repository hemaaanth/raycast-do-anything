// The Follow-Up screen: a native thread list. The search bar is the input, ↵ sends, the detail shows the answer.
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ElementNode } from "@openuidev/lang-core";
import { programFollowUps } from "../../src/ui/answer";
import {
  emailFollowUp,
  filterSuggestions,
  followUpSuggestions,
  suggestionLook,
  threadTurns,
  turnMarkdown,
} from "../../src/ui/followUp";
import { FollowUpList, type FollowUpListProps } from "../../src/ui/FollowUpView";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  return {
    List: component("List", {
      Item: component("Item", { Detail: component("ItemDetail") }),
      Section: component("Section"),
      EmptyView: component("EmptyView"),
    }),
    Icon: new Proxy({}, { get: (_, key) => String(key) }),
    Color: new Proxy({}, { get: (_, key) => String(key) }),
    ActionPanel: component("Actions"),
    Action: component("Action", { CopyToClipboard: component("Copy") }),
  };
});

const node = (typeName: string, props: Record<string, unknown>): ElementNode =>
  ({ type: "element", typeName, props }) as ElementNode;

const dossier = node("Detail", {
  title: "Example Co",
  items: [node("Meta", { title: "Stage", value: "Seed" })],
  actions: [
    node("Open", { url: "https://example.com" }),
    node("FollowUp", { text: "Email me this brief" }),
    node("FollowUp", { text: "Who are the founders?" }),
    node("FollowUp", { text: "Who are the founders?" }),
    node("Pin", {}),
  ],
});

type Shown = { name: string; props: Record<string, unknown> };
function elements(value: unknown): Shown[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!isValidElement(value)) return [];
  const element = value as ReactElement<Record<string, unknown>>;
  const name = (element.type as { displayName?: string }).displayName ?? "";
  return [{ name, props: element.props }, ...elements(element.props.children)];
}
const items = (tree: unknown) => elements(tree).filter((e) => e.name === "Item");
const sections = (tree: unknown) => elements(tree).filter((e) => e.name === "Section");
function firstAction(item: Shown) {
  const actions = elements((item.props.actions as ReactElement<{ children: unknown }>).props.children);
  return actions[0];
}

function view(extra: Partial<FollowUpListProps> = {}) {
  const sent: string[] = [];
  const props: FollowUpListProps = {
    title: "Example Co",
    markdown: "# Example Co\n\n- **Stage:** Seed",
    suggestions: followUpSuggestions(dossier),
    turns: threadTurns(
      [
        { role: "user", content: "find seed startups" },
        { role: "assistant", content: "root = List(...)" },
        { role: "user", content: '{"untrusted_data":"{}","truncated":false}' },
      ],
      "tell me about example co",
      "Example Co",
    ),
    text: "",
    onTextChange: () => undefined,
    onSubmit: (text) => sent.push(text),
    ...extra,
  };
  return { tree: FollowUpList(props), sent };
}

describe("Follow-Up suggestions", () => {
  it("reads every FollowUp the model wrote, once each, in order", () => {
    expect(programFollowUps(dossier)).toEqual(["Email me this brief", "Who are the founders?"]);
    expect(programFollowUps(null)).toEqual([]);
  });

  it("adds the app's email row only when the owner email is set and the model offered none", () => {
    expect(followUpSuggestions(dossier, "set").map((s) => s.text)).not.toContain(emailFollowUp);
    const plain = node("Detail", { title: "Weather", actions: [node("FollowUp", { text: "And tomorrow?" })] });
    expect(followUpSuggestions(plain).map((s) => s.text)).toEqual(["And tomorrow?"]);
    expect(followUpSuggestions(plain, "set").map((s) => s.text)).toEqual(["And tomorrow?", emailFollowUp]);
  });

  it("gives each suggestion a fitting tinted icon", () => {
    expect(suggestionLook("Email me this brief")).toEqual({ icon: "Envelope", tint: "Blue" });
    expect(suggestionLook("Who are the founders?")).toEqual({ icon: "TwoPeople", tint: "Magenta" });
    expect(suggestionLook("How much did they raise?")).toEqual({ icon: "Coins", tint: "Yellow" });
    expect(suggestionLook("Something else")).toEqual({ icon: "Stars", tint: "Purple" });
  });

  it("typing narrows the suggestions by word", () => {
    const list = followUpSuggestions(dossier);
    expect(filterSuggestions(list, "FOUNDERS who").map((s) => s.text)).toEqual(["Who are the founders?"]);
    expect(filterSuggestions(list, "")).toHaveLength(2);
  });
});

describe("Follow-Up thread", () => {
  it("lists user turns oldest first, skips screen data, and puts the current answer last", () => {
    const { tree } = view();
    expect(sections(tree).map((s) => s.props.title)).toEqual(["Suggested", "Thread"]);
    const turns = items(tree).filter((i) => String(i.props.id).startsWith("turn-"));
    expect(turns.map((t) => [t.props.title, t.props.subtitle])).toEqual([
      ["find seed startups", undefined],
      ["tell me about example co", "Example Co"],
    ]);
  });

  it("selects the current answer when nothing is typed, and its detail is the answer", () => {
    const { tree } = view();
    expect(tree.props.selectedItemId).toBe("turn-current");
    expect(tree.props.navigationTitle).toBe("Follow-Up");
    expect(tree.props.searchBarPlaceholder).toBe("Ask a follow-up about Example Co");
    expect(tree.props.filtering).toBe(false);
    expect(tree.props.isShowingDetail).toBe(true);
    const current = items(tree).find((i) => i.props.id === "turn-current")!;
    const detail = current.props.detail as ReactElement<{ markdown: string }>;
    expect(detail.props.markdown).toBe("# Example Co\n\n- **Stage:** Seed");
  });

  it("an older turn shows only its question", () => {
    const turn = threadTurns([{ role: "user", content: "a *b*" }], "now", "Now")[0];
    expect(turnMarkdown(turn, "# Now")).toBe("# a \\*b\\*\n\nAsked earlier in this session.");
  });
});

describe("Follow-Up sending", () => {
  it("typed text is the first row, selected, and ↵ asks it", () => {
    const { tree, sent } = view({ text: "  who invested?  " });
    expect(tree.props.selectedItemId).toBe("ask");
    const ask = items(tree)[0];
    expect(ask.props.id).toBe("ask");
    expect(ask.props.title).toBe("who invested?");
    const action = firstAction(ask);
    expect(action.props.title).toBe("Ask");
    expect(action.props.shortcut).toBeUndefined();
    (action.props.onAction as () => void)();
    expect(sent).toEqual(["who invested?"]);
  });

  it("↵ on a suggestion asks it at once", () => {
    const { tree, sent } = view();
    const row = items(tree).find((i) => i.props.title === "Who are the founders?")!;
    (firstAction(row).props.onAction as () => void)();
    expect(sent).toEqual(["Who are the founders?"]);
  });

  it("with typed text, ↵ on a thread row still asks the typed text", () => {
    const { tree, sent } = view({ text: "and revenue" });
    const row = items(tree).find((i) => i.props.id === "turn-current")!;
    (firstAction(row).props.onAction as () => void)();
    expect(sent).toEqual(["and revenue"]);
  });

  it("has an empty view with one line", () => {
    const { tree } = view({ suggestions: [], turns: [] });
    const empty = elements(tree).find((e) => e.name === "EmptyView")!;
    expect(empty.props.title).toBe("Type a follow-up, then press ↵");
  });
});
