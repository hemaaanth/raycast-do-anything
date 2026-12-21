import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ask } from "../../src/cli/ask";
import { replay, type Recording } from "../../src/agent";
import { MonidClient } from "../../src/core/monid";
import { MemoryKV } from "../../src/core/storage";
import { formatMicros } from "../../src/core/ledger";
import list from "../core/fixtures/i-photon-platforms-list.json";
import inspect from "../core/fixtures/i-weather.json";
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
      fetch: async (url) =>
        Response.json(String(url).endsWith("/inspect") ? list : { ...finished, billing: undefined, cost: undefined }),
    });
    vi.spyOn(client, "discover").mockImplementation(async () => [await client.inspect(list.provider, list.endpoint)]);
    const kv = new MemoryKV();
    await ask("List messaging platforms", client, kv, file);
    expect(output).toHaveBeenCalledWith(program);
    expect(output).toHaveBeenCalledWith(expect.stringContaining("Cost not reported"));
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

it.each([
  { input: "yes\nyes\n", status: 0, count: 3 },
  { input: "yes\n", status: 1, count: 2 },
  { input: "", status: 1, count: 0 },
  { input: "yes\nyes\n", status: 1, count: 2, capped: true },
])("piped approvals save $count receipts (cap $capped)", async ({ input, status, count, capped = false }) => {
  await mkdir(".scratch", { recursive: true });
  const dir = await mkdtemp(".scratch/ask-");
  const path = join(dir, "run.json");
  try {
    const cli = spawnSync(
      process.execPath,
      [
        "--import",
        "./test/agent/ask-fetch.mjs",
        "--import",
        "tsx",
        "src/cli/index.ts",
        "ask",
        "Email me a brief on local conditions and messaging platforms",
        "--yes-free",
        "--record",
        path,
      ],
      {
        input,
        encoding: "utf8",
        timeout: 5000,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          MONID_API_KEY: "fixture",
          ANTHROPIC_API_KEY: "fixture",
          OWNER_EMAIL: "owner@example.com",
          DAILY_SPEND_CAP_USD: capped ? "0.001" : "0.01",
          INBOX_READY: "1",
          ALLOWED_ACTION: "/send-messages",
        },
      },
    );
    expect(cli.status, cli.stderr + cli.stdout).toBe(status);
    const recording: Recording = JSON.parse(await readFile(path, "utf8"));
    expect(recording.events.at(-1)?.type).toBe("done");
    expect(recording.events.filter((e) => e.type === "receipt")).toHaveLength(count);
    const approvals = recording.events.filter((event) => event.type === "confirm_needed");
    expect(approvals[0].runs).toHaveLength(2);
    expect(cli.stdout).toContain("Total " + formatMicros(approvals[0].totalMaxCostMicros));
    expect(cli.stdout).toContain("(free)");
    expect(cli.stdout.match(/Type yes to run/g)).toHaveLength(capped ? 1 : approvals.length);
    expect(cli.stdout.match(/Charged .+ · \d+ ms/g) ?? []).toHaveLength(count);
    expect(replay(recording).replay?.filter((e) => e.type === "receipt")).toHaveLength(count);
    if (count) expect(cli.stdout).toContain("for 1 result.");
    if (capped) {
      // Both actions fit separately. The second must see the first receipt before prompting.
      expect(approvals).toHaveLength(2);
      expect(cli.stderr.match(/daily spending limit/g)).toHaveLength(1);
      expect(cli.stdout).not.toContain("Cancelled.");
    } else if (status) {
      expect(cli.stdout).toContain("Cancelled.");
      expect(recording.events.at(-2)).toMatchObject({ type: "error", code: "DECLINED" });
    } else expect(cli.stdout).toContain("Email submitted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(["paid", "free"])(
  "CLI previews a %s script, prints its per-tool limits and records only executed reads",
  async (mode) => {
    await mkdir(".scratch", { recursive: true });
    const dir = await mkdtemp(".scratch/script-");
    const path = join(dir, "recording.json");
    try {
      const cli = spawnSync(
        process.execPath,
        [
          "--import",
          "./test/agent/ask-fetch.mjs",
          "--import",
          "tsx",
          "src/cli/index.ts",
          "ask",
          "Check the available results",
          "--yes-free",
          "--record",
          path,
        ],
        {
          input: mode === "paid" ? "yes\n" : "",
          timeout: 5000,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            MONID_API_KEY: "fixture",
            ANTHROPIC_API_KEY: "fixture",
            DAILY_SPEND_CAP_USD: String(inspect.price.amount.value * 2),
            SCRIPT_MODE: mode,
          },
        },
      );
      expect(cli.status, cli.stderr + cli.stdout).toBe(0);
      const recording: Recording = JSON.parse(await readFile(path, "utf8"));
      const count = mode === "paid" ? 2 : 1;
      expect(recording.results).toHaveLength(count);
      expect(replay(recording).replay?.filter((e) => e.type === "receipt")).toHaveLength(count);
      expect(cli.stdout).toContain("await monid.run(");
      expect(cli.stdout).toContain(list.provider + list.endpoint + " · maxCalls 1");
      expect(cli.stdout.match(/Type yes to run/g) ?? []).toHaveLength(count - 1);
      if (mode === "paid") {
        const approval = recording.events.find((e) => e.type === "confirm_needed")!;
        expect(approval.runs[1].maxCalls).toBe(2);
        expect(cli.stdout).toContain(inspect.provider + inspect.endpoint + " · maxCalls 2");
        expect(cli.stdout).toContain("up to " + formatMicros(approval.runs[1].maxCostMicros));
        expect(cli.stdout).toContain("Script cap " + formatMicros(approval.totalMaxCostMicros));
        expect(cli.stdout.indexOf("Script cap")).toBeLessThan(cli.stdout.indexOf("Type yes"));
      } else expect(cli.stdout).toContain("Script cap " + formatMicros(0));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
