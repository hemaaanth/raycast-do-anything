// Pure helpers for the Ask screen: recent requests, examples and the request sent to the agent.
import type { AgentRequest } from "../agent/types";
import type { KV } from "../core/contracts";
import { truncate } from "./wording";

export const recentKey = "do-anything:ui:recent:v1";
export const maxRecents = 5;

/**
 * Starters for the empty Ask screen. Each one is a request the agent can plan with live Monid tools.
 * Prices are shown on Confirm, never here. Icon names are Raycast Icon keys; tints are Raycast Color keys.
 */
export const examples = [
  { title: "Company dossier for vercel.com", tool: "Funding · Profile · News", icon: "Building", tint: "Purple" },
  {
    title: "Cheapest nonstop flights JFK to SFO on Jan 15",
    tool: "Live fares · Pin as widget",
    icon: "Airplane",
    tint: "Blue",
  },
  { title: "What is trending on GitHub today", tool: "GitHub Trending", icon: "Code", tint: "Orange" },
] as const;

/**
 * The domain in a short selection such as "vercel.com" or "https://www.vercel.com/about".
 * Anything longer than one token, or without a dot-separated host, gives undefined.
 */
export function selectionDomain(selection: string | undefined): string | undefined {
  const text = selection?.trim();
  if (!text || /\s/.test(text) || text.length > 200) return undefined;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (text.includes("@")) return undefined;
  host = host.replace(/^www\./, "");
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) ? host : undefined;
}

/** The first suggestion when the selection is a domain or URL: a company dossier for that domain. */
export function selectionSuggestion(selection: string | undefined): string | undefined {
  const domain = selectionDomain(selection);
  return domain ? `Company dossier for ${domain}` : undefined;
}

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
