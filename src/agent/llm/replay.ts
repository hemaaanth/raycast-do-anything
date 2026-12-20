import type { Recording } from "../record";
import type { AgentEvent, LLM } from "../types";
import type { Receipt } from "../../core/contracts";
const replayReceipt = (receipt: Receipt): Receipt => ({ ...receipt, source: "replay" });

export function replay(recording: AgentEvent[] | Recording): LLM {
  const events = structuredClone(Array.isArray(recording) ? recording : recording.events);
  for (const event of events) {
    event.replay = true;
    if (event.type === "receipt") event.receipt = replayReceipt(event.receipt);
    if (event.type === "program")
      for (const result of Object.values(event.seed)) {
        if (result.receipt) result.receipt = replayReceipt(result.receipt);
      }
  }
  return {
    replay: events,
    async *stream() {
      for (const event of events) if (event.type === "program_delta") yield event.text;
    },
  };
}
