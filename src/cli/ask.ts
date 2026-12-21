import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters } from "node:util";
import { pickProvider, record, startAgent, type AgentDeps, type AgentPreferences } from "../agent";
import type { KV } from "../core/contracts";
import { formatMicros, parseUsd } from "../core/ledger";
import { createQueryRunner, type MonidClient } from "../core/monid";

export async function ask(request: string, client: MonidClient, kv: KV, recordPath?: string) {
  const env = process.env;
  const preferences: AgentPreferences = {
    ownerEmail: env.OWNER_EMAIL,
    ownerPhone: env.OWNER_PHONE,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    openaiApiKey: env.OPENAI_API_KEY,
    openaiBaseUrl: env.OPENAI_BASE_URL,
    llmModel: env.LLM_MODEL,
  };
  const dailyCapMicros = parseUsd(env.DAILY_SPEND_CAP_USD);
  const deps: AgentDeps = {
    preferences,
    kv,
    monid: client,
    now: Date.now,
    llm: pickProvider(preferences, false),
    makeQueryRunner: (confirmation) =>
      createQueryRunner({
        client,
        kv,
        confirmation,
        dailyCapMicros,
        ownerEmail: preferences.ownerEmail,
        ownerPhone: preferences.ownerPhone,
      }),
  };
  const session = recordPath ? record(recordPath, { request }, deps) : startAgent({ request }, deps);
  // One iterator keeps lines already read from a pipe for later confirmations and form fields.
  let reader: ReturnType<typeof createInterface> | undefined;
  let lines: AsyncIterator<string> | undefined;
  async function question(prompt: string): Promise<string | undefined> {
    reader ??= createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
    lines ??= reader[Symbol.asyncIterator]();
    process.stdout.write(stripVTControlCharacters(prompt));
    const line = await lines.next();
    if (!process.stdin.isTTY) process.stdout.write("\n");
    return line.done ? undefined : line.value;
  }
  const receipts = [];
  try {
    events: for await (const event of session.events) {
      switch (event.type) {
        case "step":
          console.log(stripVTControlCharacters([event.status, event.label, event.detail].filter(Boolean).join(" · ")));
          break;
        case "ask_user": {
          console.log(stripVTControlCharacters(event.question));
          const values: Record<string, string> = {};
          for (const field of event.fields) {
            const value = await question(field.label + " > ");
            if (value === undefined) {
              session.cancel();
              continue events;
            }
            values[field.id] = value;
          }
          session.answer(event.id, values);
          break;
        }
        case "confirm_needed": {
          for (const run of event.runs) {
            console.log(
              JSON.stringify(
                {
                  tool: run.tool.provider + run.tool.endpoint,
                  input: run.input,
                  recipient: run.recipient,
                  idempotencyKey: run.idempotencyKey,
                },
                null,
                2,
              ),
            );
            const price = run.classification;
            const quantity = run.maxResults === 1 ? "1 result" : `up to ${run.maxResults} results`;
            console.log(
              price.kind === "estimate"
                ? `Estimated price, billed per result. ${formatMicros(price.unitPriceMicros)} each for ${quantity}. Actual charges can exceed the estimate.`
                : "Exact price " + formatMicros(price.amountMicros),
            );
            console.log(
              `Monid maxCost ${formatMicros(run.maxCostMicros)} · CLI daily cap ${formatMicros(dailyCapMicros)}`,
            );
          }
          console.log("Total maxCost " + formatMicros(event.totalMaxCostMicros));
          if (event.totalMaxCostMicros > dailyCapMicros) {
            console.error("Set DAILY_SPEND_CAP_USD to allow this price.");
            session.confirm(event.id, false);
          } else session.confirm(event.id, (await question("Type yes to run > ")) === "yes");
          break;
        }
        case "program":
          console.log(stripVTControlCharacters(event.text));
          break;
        case "receipt":
          receipts.push({ ...event.receipt, charged: formatMicros(event.receipt.reportedCostMicros) });
          break;
        case "error":
          if (event.code === "DECLINED" || event.code === "CANCELLED") console.log("Cancelled.");
          else console.error(stripVTControlCharacters(event.code + " · " + event.message));
          process.exitCode = 1;
          break;
      }
    }
  } finally {
    reader?.close();
    session.cancel();
    if (receipts.length) console.log(JSON.stringify(receipts, null, 2));
  }
}
