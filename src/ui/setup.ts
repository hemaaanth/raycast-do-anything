// Decide whether the command can run, from preferences alone. Pure, so it is testable on Linux.
import { parseUsd } from "../core/ledger";

const providers = ["auto", "raycast", "anthropic", "openai"] as const;
type LlmProvider = (typeof providers)[number];

export interface Preferences {
  monidApiKey?: string;
  llmProvider?: LlmProvider;
  anthropicApiKey?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  llmModel?: string;
  ownerEmail?: string;
  ownerPhone?: string;
  dailySpendCapUsd?: string;
}

export type SetupState =
  | { kind: "ready"; dailyCapMicros: number }
  | { kind: "missing-monid" }
  | { kind: "missing-llm"; preference: string }
  | { kind: "bad-cap"; message: string };

export function setupState(prefs: Preferences, monidKey: string, canUseRaycastAI: boolean): SetupState {
  let dailyCapMicros: number;
  try {
    dailyCapMicros = parseUsd(prefs.dailySpendCapUsd);
  } catch (error) {
    return { kind: "bad-cap", message: (error as Error).message };
  }
  const provider = prefs.llmProvider ?? "auto";
  if (!monidKey.trim()) return { kind: "missing-monid" };
  const anthropic = !!prefs.anthropicApiKey?.trim();
  // The OpenAI base URL is optional; the agent defaults to api.openai.com.
  const openai = !!prefs.openaiApiKey?.trim();
  if (provider === "anthropic" && !anthropic) return { kind: "missing-llm", preference: "Anthropic API Key" };
  if (provider === "openai" && !openai) return { kind: "missing-llm", preference: "OpenAI API Key" };
  if (provider === "raycast" && !canUseRaycastAI) return { kind: "missing-llm", preference: "AI Provider" };
  if (provider === "auto" && !anthropic && !openai && !canUseRaycastAI)
    return { kind: "missing-llm", preference: "AI Provider" };
  return { kind: "ready", dailyCapMicros };
}

/**
 * Raycast can keep a stored dropdown value that the manifest no longer lists, such as the old
 * "replay" provider. Treat any value outside the list as "auto". Replay runs only in the CLI and tests.
 */
export function normalizePreferences(raw: Preferences): Preferences {
  const provider = raw.llmProvider as string | undefined;
  return providers.includes(provider as LlmProvider) ? raw : { ...raw, llmProvider: "auto" };
}
