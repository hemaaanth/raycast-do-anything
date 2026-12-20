import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ask } from "../../src/cli/ask";
import { replay, type Recording } from "../../src/agent";
import { MonidClient } from "../../src/core/monid";
import { MemoryKV } from "../../src/core/storage";
import list from "../core/fixtures/i-photon-platforms-list.json";
import finished from "../core/fixtures/r0-photon-platforms-list.json";

it("runs the CLI with a scripted streaming provider and records a private offline replay", async () => {
  await mkdir(".scratch", { recursive: true });
  const dir = await mkdtemp(".scratch/session-");
  const file = join(dir, "session.json");
  const tool = list.provider + list.endpoint;
  const program = `root = List("Platforms", @Each(q.platforms, "p", Item(p.displayName)))\nq = Query("${tool}", {}, {})`;
  const actions = [
    JSON.stringify({ action: "discover", q: "platforms" }),
    JSON.stringify({ action: "inspect", tool }),
    JSON.stringify({ action: "run", tool, input: {} }),
    '{"action":"render"}\n' + program,
  ];
  const llmFetch = vi.fn(
    async () =>
      new Response(
        "data: " +
          JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: actions.shift() } }) +
          '\n\ndata: {"type":"message_stop"}\n\n',
      ),
  );
  vi.stubGlobal("fetch", llmFetch);
  vi.stubEnv("ANTHROPIC_API_KEY", "test-credential");
  vi.stubEnv("DAILY_SPEND_CAP_USD", "0");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const client = new MonidClient({
      apiKey: "fixture",
      fetch: async (url) => Response.json(String(url).endsWith("/inspect") ? list : finished),
    });
    vi.spyOn(client, "discover").mockImplementation(async () => [await client.inspect(list.provider, list.endpoint)]);
    const kv = new MemoryKV();
    await ask("List messaging platforms", client, kv, file);
    expect(output).toHaveBeenCalledWith(program);
    expect(output).toHaveBeenCalledWith(expect.stringContaining(finished.runId));
    const json = await readFile(file, "utf8");
    expect(json).not.toContain("test-credential");
    expect((await stat(file)).mode & 0o077).toBe(0);
    const recording: Recording = JSON.parse(json);
    expect(recording.results[0].data).toEqual(finished.output);
    expect(recording.events.at(-1)?.type).toBe("done");
    expect(replay(recording).replay?.every((event) => event.replay)).toBe(true);
    await expect(ask("Do not overwrite", client, kv, file)).rejects.toMatchObject({ code: "EEXIST" });
    expect(llmFetch).toHaveBeenCalledTimes(4);
  } finally {
    output.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
