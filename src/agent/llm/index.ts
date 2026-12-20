import type { AgentPreferences, LLM } from "../types";
import { anthropic } from "./anthropic";
import { openAICompatible } from "./openai-compatible";
import { replay } from "./replay";
import { NoLLMError } from "./errors";
export { NoLLMError, replay };

/** @throws NoLLMError (NO_LLM) synchronously when the requested provider is unavailable. */
export function pickProvider(p: AgentPreferences, canAccessAI: boolean): LLM {
  const provider = p.llmProvider || "auto";
  const accepts = (name: string) => provider === "auto" || provider === name;
  const model = p.llmModel?.trim() || undefined;
  if (accepts("raycast") && canAccessAI)
    return {
      async *stream(request) {
        const ai = await import("./raycast-ai");
        yield* ai.stream(request);
      },
    };
  if (accepts("anthropic") && p.anthropicApiKey?.trim()) return anthropic(p.anthropicApiKey.trim(), model);
  if (accepts("openai") && p.openaiApiKey?.trim())
    return openAICompatible(p.openaiApiKey.trim(), p.openaiBaseUrl?.trim() || undefined, model);
  if (provider === "replay") {
    if (p.replay?.length) return replay(p.replay);
    throw new NoLLMError("No recording is available. Change AI Provider.");
  }
  throw new NoLLMError(
    provider === "raycast"
      ? "Enable Raycast AI or change AI Provider."
      : provider === "anthropic"
        ? "Set Anthropic API Key."
        : provider === "openai"
          ? "Set OpenAI API Key."
          : "Set Anthropic API Key or OpenAI API Key in extension preferences.",
  );
}
