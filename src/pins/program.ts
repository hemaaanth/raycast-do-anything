import { assertSendPolicy } from "../core/ledger";
import { evaluate, parseProgram } from "../openui";
import type { PinRecord } from "./store";

export async function planPin(record: PinRecord) {
  const parsed = parseProgram(record.programText);
  const tools = new Map(record.tools.map((tool) => [tool.provider + tool.endpoint, tool]));
  // Check every declaration, including queries the root does not currently display.
  for (const { toolAST } of parsed.parsed.queryStatements) {
    const tool = toolAST?.k === "Str" && tools.get(toolAST.v);
    if (!tool) throw new Error("A pinned query needs a saved tool.");
    try {
      if (assertSendPolicy(tool, {}, {})) throw new Error();
    } catch {
      throw new Error("A pinned query cannot send messages or change data.");
    }
  }
  const plan = await evaluate(
    { ...parsed, streaming: true },
    {
      tools: record.tools,
      mode: "preview",
      queryRunner: async () => {
        throw new Error("Pin validation cannot run tools.");
      },
    },
  );
  if (!plan.root) throw new Error("This answer has no screen to pin.");
  return { parsed, tools, queries: plan.queries };
}
