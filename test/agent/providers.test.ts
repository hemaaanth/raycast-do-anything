import { afterEach, expect, it, vi } from "vitest";
import { pickProvider } from "../../src/agent/llm";
import type { StreamRequest } from "../../src/agent/types";

const request: StreamRequest = {
  system: "instructions",
  messages: [{ role: "user", content: "request" }],
  signal: new AbortController().signal,
};
const ask = vi.hoisted(() => vi.fn());
vi.mock("@raycast/api", () => ({ AI: { ask }, environment: { canAccess: () => true } }));
afterEach(() => vi.unstubAllGlobals());

function stubStream(data: string) {
  const bytes = new TextEncoder().encode(data);
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
it("selects Raycast first and forwards chunks", async () => {
  ask.mockReturnValue(
    Object.assign(Promise.resolve("ABC"), {
      on: (_event: string, cb: (chunk: string) => void) => {
        cb("A");
        cb("BC");
      },
    }),
  );
  const llm = pickProvider({ anthropicApiKey: "test" }, true);
  expect(await collect(llm.stream(request))).toEqual(["A", "BC"]);
  expect(ask).toHaveBeenCalledWith(
    expect.stringContaining("instructions"),
    expect.objectContaining({ signal: request.signal }),
  );
});
it("uses Anthropic before OpenAI and decodes fragmented UTF-8", async () => {
  const fetch = stubStream(
    'event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"✈"}}\r\n\r\ndata: {"type":"message_stop"}\n\n',
  );
  const llm = pickProvider({ anthropicApiKey: "test", openaiApiKey: "test" }, false);
  expect(await collect(llm.stream(request))).toEqual(["✈"]);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect(JSON.parse(String(init.body))).toMatchObject({
    model: "claude-sonnet-5-5",
    stream: true,
    system: request.system,
    messages: request.messages,
  });
});
it("uses compatible chat completions and the selected model", async () => {
  const fetch = stubStream('data: {"choices":[{"delta":{"content":"abc"}}]}\n\ndata: [DONE]\n\n');
  const llm = pickProvider(
    { openaiBaseUrl: "https://example.com/v1/", openaiApiKey: "test", llmModel: "local" },
    false,
  );
  expect(await collect(llm.stream(request))).toEqual(["abc"]);
  expect(fetch.mock.calls[0][0]).toBe("https://example.com/v1/chat/completions");
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({ model: "local", stream: true });
});
it("never treats an interrupted response as a complete action", async () => {
  stubStream('data: {"choices":[{"delta":{"content":"abc"}}]}\n\n');
  await expect(collect(pickProvider({ openaiApiKey: "test" }, false).stream(request))).rejects.toMatchObject({
    code: "PROVIDER_DOWN",
  });
});
it("never silently chooses a recording or a different explicit provider", () => {
  for (const preferences of [
    { replay: [{ type: "done" as const }] },
    { llmProvider: "anthropic", openaiApiKey: "test" },
    { llmProvider: "replay" },
  ])
    expect(() => pickProvider(preferences, false)).toThrow(expect.objectContaining({ code: "NO_LLM" }));
});
async function collect(stream: AsyncIterable<string>) {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

it.each([
  [401, "AUTH"],
  [403, "AUTH"],
  [429, "RATE_LIMITED"],
  [500, "PROVIDER_DOWN"],
  [529, "PROVIDER_DOWN"],
] as const)("classifies provider HTTP %s", async (status, code) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status }));
  await expect(collect(pickProvider({ anthropicApiKey: "test" }, false).stream(request))).rejects.toMatchObject({
    code,
  });
});
it("reports an overloaded provider mid-stream", async () => {
  stubStream('data: {"type":"error","error":{"type":"overloaded_error"}}\n\n');
  await expect(collect(pickProvider({ anthropicApiKey: "test" }, false).stream(request))).rejects.toMatchObject({
    code: "PROVIDER_DOWN",
    message: "The AI provider has a problem. Try again.",
  });
});
it("exposes the synchronous provider setup error from the public API", async () => {
  const api = await import("../../src/agent");
  expect(() => api.pickProvider({}, false)).toThrow(api.NoLLMError);
});

it.each([
  [401, "AUTH"],
  [403, "AUTH"],
  [429, "RATE_LIMITED"],
  [503, "PROVIDER_DOWN"],
] as const)("redacts Raycast AI status %i", async (status, code) => {
  ask.mockImplementationOnce(() =>
    Object.assign(Promise.reject(Object.assign(new Error("private provider details"), { status })), { on: vi.fn() }),
  );
  await expect(collect(pickProvider({}, true).stream(request))).rejects.toMatchObject({
    code,
    message: expect.not.stringContaining("private"),
  });
});
it("redacts synchronous errors from AI.ask", async () => {
  ask.mockImplementationOnce(() => {
    throw new Error("private provider details");
  });
  await expect(collect(pickProvider({}, true).stream(request))).rejects.toMatchObject({
    code: "PROVIDER_DOWN",
    message: "The AI provider has a problem. Try again.",
  });
});
