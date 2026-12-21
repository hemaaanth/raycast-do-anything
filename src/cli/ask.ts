import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters } from "node:util";
import { pickProvider, record, startAgent, type AgentDeps, type AgentPreferences } from "../agent";
import type { KV } from "../core/contracts";
import { Ledger, formatMicros, parseUsd } from "../core/ledger";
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
    onScript(body, runs, totalMaxCostMicros) {
      console.log("Script\n" + stripVTControlCharacters(body));
      for (const run of runs) {
        if (run.classification.kind !== "exact") throw new Error("Scripts require exact pricing.");
        console.log(
          stripVTControlCharacters(
            [
              run.tool.provider + run.tool.endpoint,
              "maxCalls " + run.maxCalls,
              formatMicros(run.classification.amountMicros) + " per call",
              "up to " + formatMicros(run.maxCostMicros),
            ].join(" · "),
          ),
        );
      }
      console.log(
        "Script cap " + formatMicros(totalMaxCostMicros) + " · CLI daily cap " + formatMicros(dailyCapMicros),
      );
    },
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
  let overLimit = false;
  try {
    events: for await (const event of session.events) {
      switch (event.type) {
        case "step": {
          const parts = [event.status, event.label, event.detail];
          if (event.tool && !event.label.includes(event.tool) && event.detail !== event.tool)
            parts.splice(1, 0, event.tool);
          if (event.kind === "run" && event.status === "done")
            parts.push(event.costMicros == null ? "Cost not reported" : "Charged " + formatMicros(event.costMicros));
          if (event.ms !== undefined) parts.push(event.ms + " ms");
          console.log(stripVTControlCharacters(parts.filter(Boolean).join(" · ")));
          break;
        }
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
          if (!event.runs[0].maxCalls) {
            for (const run of event.runs) {
              const { classification, maxResults, input, recipient, idempotencyKey } = run;
              const quantity = maxResults === 1 ? "1 result" : `up to ${maxResults} results`;
              const price =
                classification.kind === "estimate"
                  ? `Estimated price, billed per result. ${formatMicros(classification.unitPriceMicros)} each for ${quantity}. Actual charges can exceed the estimate.`
                  : "Exact price " +
                    formatMicros(classification.amountMicros) +
                    (run.maxCostMicros === 0 ? " (free)" : "");
              const parts = [
                run.tool.provider + run.tool.endpoint,
                price,
                "Monid maxCost " + formatMicros(run.maxCostMicros),
                run.purpose,
                JSON.stringify({ input, recipient, idempotencyKey }),
              ];
              console.log(stripVTControlCharacters(parts.filter(Boolean).join(" · ")));
            }
            const total = event.runs.some((run) => run.classification.kind === "estimate")
              ? "Estimated total"
              : "Total";
            console.log(
              `${total} ${formatMicros(event.totalMaxCostMicros)} · CLI daily cap ${formatMicros(dailyCapMicros)}`,
            );
          }
          if (
            event.totalMaxCostMicros > 0 &&
            event.totalMaxCostMicros > dailyCapMicros - (await new Ledger(kv).committedToday())
          ) {
            overLimit = true;
            console.error("This request would exceed the daily spending limit. Check DAILY_SPEND_CAP_USD.");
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
          if (event.code === "DECLINED" || event.code === "CANCELLED") {
            if (!overLimit) console.log("Cancelled.");
          } else console.error(stripVTControlCharacters(event.code + " · " + event.message));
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
