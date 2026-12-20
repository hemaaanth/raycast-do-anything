// Pure helpers for the Ask screen: recent requests, examples and the request sent to the agent.
import type { AgentRequest } from "../agent/types";
import type { KV } from "../core/contracts";
import { truncate } from "./wording";

export const recentKey = "do-anything:ui:recent:v1";
export const maxRecents = 5;

/** Each example maps to a Monid tool that was run live. Prices are shown on Confirm, never here. */
export const examples = [
  { title: "Weather in New York for 3 days", tool: "Weather" },
  { title: "Nonstop flights New York to San Francisco on Dec 28", tool: "Flights" },
  { title: "Search the web for best new Raycast extensions", tool: "Web Search" },
] as const;

/** Only the typed text is kept. Selected text never goes into storage. */
export async function loadRecents(kv: KV): Promise<string[]> {
  const value = await kv.get<unknown>(recentKey);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").slice(0, maxRecents)
    : [];
}

export function addRecent(list: readonly string[], text: string): string[] {
  const clean = text.trim();
  if (!clean) return list.slice(0, maxRecents);
  const key = clean.toLowerCase();
  return [clean, ...list.filter((item) => item.toLowerCase() !== key)].slice(0, maxRecents);
}

export async function rememberRequest(kv: KV, text: string) {
  await kv.set(recentKey, addRecent(await loadRecents(kv), text));
}

export function matchesSearch(text: string, search: string) {
  const query = search.trim().toLowerCase();
  return !query || text.toLowerCase().includes(query);
}

/** The agent reads at most this much selected text. Longer text is cut here so the launch context stays small. */
export const maxSelection = 8000;

/** Trimmed, capped selected text, or undefined when there is none. */
export function cleanSelection(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  return text.trim().slice(0, maxSelection).trim() || undefined;
}

/** What "Ask About Selection" hands to "Do Anything" through launchContext. Never logged or stored. */
export interface SelectionContext {
  selection?: string;
  /** Set when the command found no selected text, so Do Anything can say so. */
  noSelection?: boolean;
}

export function selectionContext(text: unknown): SelectionContext {
  const selection = cleanSelection(text);
  return selection ? { selection } : { noSelection: true };
}

/** Read the selection Do Anything was opened with. Anything else in the context is ignored. */
export function launchSelection(context: unknown): { selection?: string; noSelection: boolean } {
  if (!context || typeof context !== "object") return { noSelection: false };
  const value = context as SelectionContext;
  const selection = cleanSelection(value.selection);
  return { selection, noSelection: !selection && value.noSelection === true };
}

export function selectionLabel(selection: string) {
  return `Use selection: ${truncate(selection.replace(/\s+/g, " ").trim(), 80)}`;
}

/** Build the agent request. With no typed text, the selection itself is the subject. */
export function buildRequest(text: string, selection: string | undefined, useSelection: boolean): AgentRequest | null {
  const request = text.trim();
  const selected = useSelection ? selection?.trim() || undefined : undefined;
  if (!request && !selected) return null;
  return { request: request || "Help me with the selected text.", selection: selected };
}

/** The empty pin slot's hint. ⌘⇧P is Raycast's Keyboard.Shortcut.Common.Pin, used by the answer's Pin action. */
export const howToPin = "Ask something, then press ⌘⇧P on the answer.";

/** Text in a fenced block, so Markdown in it shows as typed. The fence is longer than any backtick run inside. */
export function plainTextBlock(text: string) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}
