import type { LLM } from "../types";
import { streamText } from "./sse";

export function anthropic(key: string, model = "claude-sonnet-5-5"): LLM {
  return {
    stream: ({ system, messages, signal }) =>
      streamText(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": key, "anthropic-version": "2023-06-01" },
        { system, messages, model, max_tokens: 4096 },
        signal,
      ),
  };
}
