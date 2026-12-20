import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("confirms setup and send separately and persists the CLI ledger between processes", async () => {
  const dir = await mkdtemp(resolve(".agentmail-test-"));
  function cli(args: string[], input = "", env: Record<string, string> = {}) {
    const result = spawnSync(
      process.execPath,
      ["--import", "./test/cli/agentmail-fetch.mjs", "--import", "tsx", "src/cli/index.ts", ...args],
      {
        input,
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, HOME: dir, MONID_API_KEY: "fixture", OWNER_EMAIL: "owner@example.com", ...env },
      },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return result.stdout;
  }
  try {
    const cancelled = cli(["email-setup"], "no\n");
    expect(cancelled).toContain("Exact price $1.00");
    expect(cancelled).toContain("Cancelled.");
    const setup = cli(["email-setup"], "yes\n", { ALLOWED_ACTION: "/create-inboxes" });
    expect(setup).toContain('"inboxId": "sender@example.com"');
    expect(setup).toContain('"charged": "$1.00"');
    const ready = cli(["email-setup"], "", { INBOX_READY: "1" });
    expect(ready).toContain('"status": "ready"');
    expect(ready).not.toContain("Type yes");
    const sent = cli(
      ["run", "agentmail", "/send-messages", "--input", JSON.stringify({ body: { subject: "Report", text: "Done" } })],
      "yes\n",
      { INBOX_READY: "1", ALLOWED_ACTION: "/send-messages" },
    );
    expect(sent).toContain("From sender@example.com to owner@example.com");
    expect(sent).toContain("Estimated price, billed per result. $0.001 each");
    expect(sent).toContain('"charged": "$0.001"');
    const ledger = JSON.parse(cli(["receipts"]));
    expect(ledger.todayReported).toBe("$1.001");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 15000);
