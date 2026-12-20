import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { classifyPrice } from "../core/contracts";
import { Ledger, formatMicros, maxCostFor, parseUsd } from "../core/ledger";
import { MonidClient, MonidError, createQueryRunner } from "../core/monid";
import { FileKV } from "../core/storage";

const usage = `Usage: npm run cli -- <command>
  ask <request> [--yes-free] [--record <path>]
  discover <query>
  inspect <provider> <endpoint>
  run <provider> <endpoint> [--input '<JSON>'] --max-cost <USD> [--max-results <count>] [--idempotency-key <key>]
  wallet
  receipts`;

function print(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: "string" },
      "yes-free": { type: "boolean" },
      record: { type: "string" },
      "max-cost": { type: "string" },
      "max-results": { type: "string" },
      "idempotency-key": { type: "string" },
    },
  });
  const [command, provider, endpoint] = positionals;
  const kv = new FileKV(join(homedir(), ".config/raycast-do-anything/cli"));
  if (command === "receipts") {
    const ledger = new Ledger(kv);
    const receipts = await ledger.list();
    return print({
      todayReported: formatMicros(await ledger.totalToday()),
      receipts: receipts.map((row) => ({ ...row, charged: formatMicros(row.reportedCostMicros) })),
    });
  }
  if (!["ask", "wallet", "discover", "inspect", "run"].includes(command)) throw new Error(usage);
  const apiKey = process.env.MONID_API_KEY?.trim();
  if (!apiKey) throw new Error("Set MONID_API_KEY to use live Monid tools.");
  const client = new MonidClient({ apiKey });
  if (command === "wallet") return print(await client.walletBalance());
  if (!provider) throw new Error(usage);
  if (command === "ask") {
    // Exact free reads already run automatically. --yes-free never approves an action.
    const { ask } = await import("./ask");
    return ask(positionals.slice(1).join(" "), client, kv, values.record);
  }
  if (command === "discover") return print(await client.discover(positionals.slice(1).join(" ")));
  if (!endpoint?.startsWith("/")) throw new Error("Supply a provider and an endpoint beginning with /.");
  if (command === "inspect") return print(await client.inspect(provider, endpoint));
  if (!values["max-cost"]?.trim()) throw new Error("Specify --max-cost in USD.");
  if (positionals.length > 4 || (values.input && positionals[3])) throw new Error(usage);
  const input = z.record(z.string(), z.unknown()).safeParse(JSON.parse(values.input ?? positionals[3] ?? "{}"));
  if (!input.success) throw new Error("Provide a JSON object as the tool input.");
  const maxCostMicros = parseUsd(values["max-cost"]);
  const maxResults = values["max-results"] === undefined ? undefined : Number(values["max-results"]);
  const dailyCapMicros = parseUsd(process.env.DAILY_SPEND_CAP_USD ?? values["max-cost"]);
  const tool = await client.inspect(provider, endpoint);
  const price = classifyPrice(tool.price);
  const expected = maxCostFor(tool.price, maxResults);
  if (expected !== maxCostMicros)
    throw new Error("The inspected total requires --max-cost " + formatMicros(expected).slice(1) + " USD.");
  const query = { tool: provider + endpoint, args: input.data };
  const idempotencyKey = values["idempotency-key"] ?? randomUUID();
  const runner = createQueryRunner({
    kv,
    client,
    dailyCapMicros,
    ownerEmail: process.env.OWNER_EMAIL,
    ownerPhone: process.env.OWNER_PHONE,
    confirmation: { query, idempotencyKey, maxCostMicros, maxResults },
  });
  print(query);
  if (price.kind === "estimate")
    console.log(
      `Estimated price, billed per result. ${formatMicros(price.unitPriceMicros)} each, up to ${maxResults} results. Actual charges can exceed the estimate.`,
    );
  else console.log("Exact price " + formatMicros(expected));
  console.log(`Monid maxCost ${formatMicros(maxCostMicros)} · CLI daily cap ${formatMicros(dailyCapMicros)}`);
  console.log("Retry this same request with --idempotency-key " + idempotencyKey);
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await reader.question("Type yes to run: ")) !== "yes") return console.log("Cancelled.");
  } finally {
    reader.close();
  }
  const result = await runner(query, { mode: "interactive" });
  print({ ...result, charged: formatMicros(result.receipt?.reportedCostMicros ?? null) });
}
main().catch((error) => {
  if (error instanceof MonidError && error.receipt) print(error.receipt);
  console.error(error instanceof SyntaxError ? "Provide valid JSON as the tool input." : error.message);
  process.exitCode = 1;
});
