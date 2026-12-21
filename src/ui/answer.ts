// Pure helpers for the Answer screen: intent routing, Markdown export and follow-up history.
import type { ElementNode } from "@openuidev/lang-core";
import type { ActionIntent } from "../core/contracts";
import type { Message } from "../agent/types";

export interface IntentHandlers {
  openUrl(url: string): void;
  copy(text: string): void;
  followUp(text: string): void;
  pin(): void;
  runTool(intent: Extract<ActionIntent, { type: "run_tool" }>): void;
}

/** Every answer action goes through here. A run_tool intent only ever opens Confirm. */
export function routeIntent(intent: ActionIntent, handlers: IntentHandlers) {
  switch (intent.type) {
    case "open_url":
      return handlers.openUrl(intent.url);
    case "copy":
      return handlers.copy(intent.text);
    case "follow_up":
      return handlers.followUp(intent.text);
    case "pin":
      return handlers.pin();
    case "run_tool":
      return handlers.runTool(intent);
  }
}

/** The conversation so far, so a follow-up can build on the last answer. */
export function followUpHistory(history: Message[] | undefined, request: string, programText: string): Message[] {
  return [...(history ?? []), { role: "user", content: request }, { role: "assistant", content: programText }];
}

function isNode(value: unknown): value is ElementNode {
  return (
    !!value &&
    typeof value === "object" &&
    (value as ElementNode).type === "element" &&
    typeof (value as ElementNode).typeName === "string"
  );
}

function plain(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return "";
}

/** The FollowUp(...) actions the model wrote into this answer, once each, in program order. */
export function programFollowUps(root: ElementNode | null): string[] {
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isNode(value)) return;
    const text = plain(value.props.text);
    if (value.typeName === "FollowUp" && text && !texts.includes(text)) texts.push(text);
    Object.values(value.props).forEach(visit);
  };
  visit(root);
  return texts;
}

const skip = new Set(["Open", "Copy", "RunTool", "FollowUp", "Pin", "Tile", "Entry", "Field"]);

/** A readable Markdown copy of what is on screen. Actions and widget tiles are left out. */
export function answerMarkdown(root: ElementNode | null): string {
  if (!root) return "";
  const lines: string[] = [];
  const title = plain(root.props.title);
  if (title) lines.push("# " + title, "");
  const walk = (node: ElementNode, depth: number) => {
    if (skip.has(node.typeName)) return;
    const p = node.props;
    if (node !== root) {
      if (node.typeName === "Section") {
        if (plain(p.title)) lines.push("", "## " + plain(p.title));
      } else if (node.typeName === "Meta") {
        lines.push(`- **${plain(p.title)}:** ${plain(p.value) || "Not reported"}`);
      } else if (node.typeName === "Picture") {
        const url = plain(p.url);
        lines.push(`- ${url ? `[${plain(p.title)}](${url})` : plain(p.title)}`);
      } else if (plain(p.title)) {
        const accessories = Array.isArray(p.accessories) ? p.accessories.map(plain).filter(Boolean) : [];
        const rest = [plain(p.subtitle), ...accessories].filter(Boolean).join(", ");
        lines.push(`${"  ".repeat(Math.max(0, depth - 1))}- ${plain(p.title)}${rest ? ": " + rest : ""}`);
      }
    }
    if (plain(p.markdown)) lines.push(plain(p.markdown), "");
    for (const key of ["items", "metadata"]) {
      const children = p[key];
      if (Array.isArray(children))
        for (const child of children)
          if (isNode(child)) walk(child, node.typeName === "Section" || node === root ? depth : depth + 1);
    }
  };
  walk(root, 1);
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isPinNode(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    (value as ElementNode).type === "element" &&
    (value as ElementNode).typeName === "Pin"
  );
}
function dropPin(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((v) => !isPinNode(v)).map(dropPin);
  if (!value || typeof value !== "object") return value;
  const node = value as ElementNode;
  if (node.type !== "element") return value;
  return { ...node, props: Object.fromEntries(Object.entries(node.props).map(([k, v]) => [k, dropPin(v)])) };
}

/**
 * The Answer screen always offers its own "Pin to Root Search" action with the Pin shortcut.
 * So a Pin() action in the program is removed here; otherwise the Action Panel would list it twice.
 */
export function withoutProgramPin<T extends { root: ElementNode | null }>(program: T): T {
  return program.root ? { ...program, root: dropPin(program.root) as ElementNode } : program;
}
