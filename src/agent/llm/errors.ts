export class NoLLMError extends Error {
  readonly code = "NO_LLM";
}

const errors = {
  AUTH: "The AI key was refused. Check the key in preferences.",
  RATE_LIMITED: "The AI provider is rate limiting. Wait a moment and try again.",
  PROVIDER_DOWN: "The AI provider has a problem. Try again.",
};
export class ProviderError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}
