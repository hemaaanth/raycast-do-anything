// Pure helpers for the Ask screen: recent requests, examples and the request sent to the agent.
import type { AgentRequest } from "../agent/types";
import type { KV } from "../core/contracts";

export const recentKey = "do-anything:ui:recent:v1";
export const maxRecents = 5;
/** The Ask screen shows at most this many recent requests, so the starters stay above the fold. */
export const shownRecents = 3;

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

/** Recent requests, newest first. Only the typed text is kept. */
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

/** Build the agent request from the typed text. Empty text gives null. */
export function buildRequest(text: string): AgentRequest | null {
  const request = text.trim();
  return request ? { request } : null;
}

/** The empty pin slot's hint. ⌘⇧P is Raycast's Keyboard.Shortcut.Common.Pin, used by the answer's Pin action. */
export const howToPin = "Ask something, then press ⌘⇧P on the answer.";
