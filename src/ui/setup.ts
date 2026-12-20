// Decide whether the command can run, from preferences alone. Pure, so it is testable on Linux.
import { parseUsd } from "../core/ledger";

export interface Preferences {
  monidApiKey?: string;
  llmProvider?: "auto" | "raycast" | "anthropic" | "openai" | "replay";
  anthropicApiKey?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  llmModel?: string;
  ownerEmail?: string;
  ownerPhone?: string;
  dailySpendCapUsd?: string;
}

export type SetupState =
  | { kind: "ready"; replay: boolean; dailyCapMicros: number }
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
  if (provider === "replay") return { kind: "ready", replay: true, dailyCapMicros };
  if (!monidKey.trim()) return { kind: "missing-monid" };
  const anthropic = !!prefs.anthropicApiKey?.trim();
  const openai = !!prefs.openaiBaseUrl?.trim() && !!prefs.openaiApiKey?.trim();
  if (provider === "anthropic" && !anthropic) return { kind: "missing-llm", preference: "Anthropic API Key" };
  if (provider === "openai" && !openai)
    return {
      kind: "missing-llm",
      preference: prefs.openaiBaseUrl?.trim() ? "OpenAI API Key" : "OpenAI Base URL",
    };
  if (provider === "raycast" && !canUseRaycastAI) return { kind: "missing-llm", preference: "AI Provider" };
  if (provider === "auto" && !anthropic && !openai && !canUseRaycastAI)
    return { kind: "missing-llm", preference: "AI Provider" };
  return { kind: "ready", replay: false, dailyCapMicros };
}
