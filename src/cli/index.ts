import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { classifyPrice } from "../core/contracts";
import { Ledger, formatMicros, maxCostFor, parseUsd } from "../core/ledger";
import {
  MonidClient,
  MonidError,
  createQueryRunner,
  InboxPendingError,
  ensureOwnerEmail,
  createOwnerInbox,
  ownerInboxQuery,
} from "../core/monid";
import { ownerEmailInput } from "../core/monid/agentmail";
import { FileKV } from "../core/storage";

const usage = `Usage: npm run cli -- <command>
  ask <request> [--yes-free] [--record <path>]
  discover <query>
  inspect <provider> <endpoint>
  run <provider> <endpoint> [--input '<JSON>'] --max-cost <USD> [--max-results <count>] [--idempotency-key <key>]
  email-setup [--idempotency-key <key>]
  wallet
  receipts`;

function print(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
async function confirmRun(maxCostMicros: number, dailyCapMicros: number, idempotencyKey: string) {
  console.log(`Monid maxCost ${formatMicros(maxCostMicros)} · CLI daily cap ${formatMicros(dailyCapMicros)}`);
  console.log("Retry this same request with --idempotency-key " + idempotencyKey);
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const approved = (await reader.question("Type yes to run: ")) === "yes";
    if (!approved) console.log("Cancelled.");
    return approved;
  } finally {
    reader.close();
  }
}

// Without a configured daily limit, ask to cover only this email action above today's reported charges.
async function emailCap(kv: FileKV, maxCostMicros: number) {
  return process.env.DAILY_SPEND_CAP_USD === undefined
    ? (await new Ledger(kv).totalToday()) + maxCostMicros
    : parseUsd(process.env.DAILY_SPEND_CAP_USD);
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
    const apiKey = process.env.MONID_API_KEY?.trim();
    const ledger = new Ledger(kv, apiKey ? new MonidClient({ apiKey }) : undefined);
    const [receipts, total] = await Promise.all([ledger.list(), ledger.totalToday()]);
    return print({
      todayReported: formatMicros(total),
      receipts: receipts.map((row) => ({ ...row, charged: formatMicros(row.reportedCostMicros) })),
    });
  }
  if (!["ask", "email-setup", "wallet", "discover", "inspect", "run"].includes(command)) throw new Error(usage);
  const apiKey = process.env.MONID_API_KEY?.trim();
  if (!apiKey) throw new Error("Set MONID_API_KEY to use live Monid tools.");
  const client = new MonidClient({ apiKey });
  if (command === "wallet") return print(await client.walletBalance());
  const ownerEmail = process.env.OWNER_EMAIL;
  const idempotencyKey = values["idempotency-key"] ?? randomUUID();
  if (command === "email-setup") {
    const state = await ensureOwnerEmail({ client, kv, ownerEmail });
    print(state);
    if (state.status === "needs_owner_email" || !ownerEmail)
      return console.log("Set OWNER_EMAIL to your own email address.");
    if (state.status === "pending_inbox") throw new InboxPendingError();
    if (state.status === "ready") return;
    if (state.price.kind !== "exact") throw new Error("Inbox creation requires an exact price.");
    const maxCostMicros = state.price.amountMicros;
    if (values["max-cost"] !== undefined && parseUsd(values["max-cost"]) !== maxCostMicros)
      throw new Error("The inbox price does not match --max-cost.");
    const dailyCapMicros = await emailCap(kv, maxCostMicros);
    const query = ownerInboxQuery();
    print(query);
    console.log("Exact price " + formatMicros(maxCostMicros));
    if (!(await confirmRun(maxCostMicros, dailyCapMicros, idempotencyKey))) return;
    const result = await createOwnerInbox({
      client,
      kv,
      ownerEmail,
      dailyCapMicros,
      confirmation: { query, idempotencyKey, maxCostMicros },
    });
    return print(result.receipt ? { ...result, charged: formatMicros(result.receipt.reportedCostMicros) } : result);
  }
  if (!provider) throw new Error(usage);
  if (command === "ask") {
    // Exact free reads already run automatically. --yes-free never approves an action.
    const { ask } = await import("./ask");
    return ask(positionals.slice(1).join(" "), client, kv, values.record);
  }
  if (command === "discover") return print(await client.discover(positionals.slice(1).join(" ")));
  if (!endpoint?.startsWith("/")) throw new Error("Supply a provider and an endpoint beginning with /.");
  if (command === "inspect") return print(await client.inspect(provider, endpoint));
  const email = provider === "agentmail" && endpoint === "/send-messages";
  if (!email && !values["max-cost"]?.trim()) throw new Error("Specify --max-cost in USD.");
  if (positionals.length > 4 || (values.input && positionals[3])) throw new Error(usage);
  const input = z.record(z.string(), z.unknown()).safeParse(JSON.parse(values.input ?? positionals[3] ?? "{}"));
  if (!input.success) throw new Error("Provide a JSON object as the tool input.");
  const maxResults = values["max-results"] === undefined ? (email ? 1 : undefined) : Number(values["max-results"]);
  const tool = await client.inspect(provider, endpoint);
  const price = classifyPrice(tool.price);
  const expected = maxCostFor(tool.price, maxResults);
  const maxCostMicros = values["max-cost"] === undefined ? expected : parseUsd(values["max-cost"]);
  if (expected !== maxCostMicros)
    throw new Error("The inspected total requires --max-cost " + formatMicros(expected).slice(1) + " USD.");
  const query = { tool: provider + endpoint, args: input.data };
  if (email) {
    if (price.kind !== "estimate" || maxResults !== 1) throw new Error("Only one per-result owner email can be sent.");
    const state = await ensureOwnerEmail({ client, kv, ownerEmail });
    if (state.status === "pending_inbox") throw new InboxPendingError();
    if (state.status !== "ready") throw new Error("Run email-setup with OWNER_EMAIL first.");
    const { body } = await ownerEmailInput(kv, ownerEmail, tool, input.data);
    console.log(`From ${body.inboxId} to ${body.to}`);
  }
  const dailyCapMicros = email
    ? await emailCap(kv, maxCostMicros)
    : parseUsd(process.env.DAILY_SPEND_CAP_USD ?? values["max-cost"]);
  const runner = createQueryRunner({
    kv,
    client,
    dailyCapMicros,
    ownerEmail,
    ownerPhone: process.env.OWNER_PHONE,
    confirmation: { query, idempotencyKey, maxCostMicros, maxResults },
  });
  print(query);
  if (price.kind === "estimate")
    console.log(
      `Estimated price, billed per result. ${formatMicros(price.unitPriceMicros)} each, up to ${maxResults} results. Actual charges can exceed the estimate.`,
    );
  else console.log("Exact price " + formatMicros(expected));
  if (!(await confirmRun(maxCostMicros, dailyCapMicros, idempotencyKey))) return;
  const result = await runner(query, { mode: "interactive" });
  print({ ...result, charged: formatMicros(result.receipt?.reportedCostMicros ?? null) });
}
main().catch((error) => {
  if (error instanceof MonidError && error.receipt) print(error.receipt);
  console.error(error instanceof SyntaxError ? "Provide valid JSON as the tool input." : error.message);
  process.exitCode = 1;
});
