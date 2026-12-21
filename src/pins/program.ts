import { evaluate, parseProgram } from "../openui";
import type { PinRecord } from "./store";

export async function planPin(record: PinRecord) {
  const parsed = parseProgram(record.programText);
  const plan = await evaluate(parsed, {
    tools: record.tools,
    mode: "preview",
    streaming: true,
    queryRunner: async () => {
      throw new Error("Pin validation cannot run tools.");
    },
  });
  if (plan.warnings.length) throw new Error(plan.warnings[0]);
  if (!plan.root) throw new Error("This answer has no screen to pin.");
  const tools = new Map(record.tools.map((tool) => [tool.provider + tool.endpoint, tool]));
  return { parsed, tools, queries: plan.queries };
}
