import { z } from "zod";
import { purpose } from "../purpose";
import type { AgentEvent, LLM } from "../types";

const text = z.string();
const micros = z.number().int().nonnegative();
const fields = z.record(text, z.unknown());
const tool = z.object({
  provider: text,
  p50Ms: z.number().nonnegative().optional(),
  endpoint: text.startsWith("/"),
  title: text,
  description: text,
  inputSchema: fields,
  method: text.optional(),
  categories: z.array(text).optional(),
  notes: z.array(text).optional(),
  price: z
    .looseObject({ type: text, amount: z.object({ currency: z.literal("USD"), value: z.number() }).optional() })
    .nullable(),
});
const receipt = z.object({
  runId: text,
  provider: text,
  endpoint: text,
  status: z.enum(["READY", "RUNNING", "STOPPING", "COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"]),
  reportedCostMicros: micros.nullable(),
  maxCostMicros: micros,
  startedAt: z.number(),
  finishedAt: z.number(),
  costSource: z.enum(["billing.reportedCost", "cost"]).nullish(),
  resources: z.array(fields).optional(),
  approvalId: text.optional(),
  pinId: text.optional(),
  source: z.enum(["live", "replay"]).transform(() => "replay" as const),
});
const result = z.object({
  data: z.unknown(),
  fetchedAt: z.number(),
  fromCache: z.boolean(),
  cacheReason: text.optional(),
  receipt: receipt.optional(),
});
const event = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("step"),
    id: text,
    kind: z.enum(["discover", "inspect", "run", "render"]),
    label: text,
    status: z.enum(["active", "done", "failed"]),
    detail: text.optional(),
    tool: text.optional(),
    costMicros: micros.optional(),
    ms: z.number().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("confirm_needed"),
    id: text,
    totalMaxCostMicros: micros,
    runs: z
      .array(
        z.object({
          purpose,
          tool,
          input: fields,
          classification: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("exact"), amountMicros: micros }),
            z.object({ kind: z.literal("estimate"), unitPriceMicros: micros }),
          ]),
          maxCostMicros: micros,
          maxCalls: z.number().int().min(1).max(6).optional(),
          maxResults: z.number().int().min(1).max(1000).optional(),
          isSend: z.boolean(),
          recipient: text.optional(),
          idempotencyKey: text,
        }),
      )
      .min(1)
      .max(6),
  }),
  z.object({
    type: z.literal("ask_user"),
    id: text,
    question: text,
    fields: z.array(
      z.object({ id: text, label: text, placeholder: text.optional(), required: z.boolean().optional() }),
    ),
  }),
  z.object({ type: z.literal("program_delta"), text }),
  z.object({ type: z.literal("program"), text, tools: z.array(tool), seed: z.record(text, result).default({}) }),
  z.object({ type: z.literal("receipt"), receipt }),
  z.object({ type: z.literal("error"), code: text, message: text }),
  z.object({ type: z.literal("done") }),
]);
const recording = z
  .array(event)
  .nonempty()
  .refine((events) =>
    events.every((e) => {
      if (e.type !== "confirm_needed") return true;
      if (e.runs.length > 1 && e.runs.some((run) => run.isSend)) return false;
      if (e.runs.some((run) => run.maxCalls !== undefined)) {
        if (
          e.runs.some(
            (run) =>
              run.isSend ||
              !run.maxCalls ||
              run.classification.kind !== "exact" ||
              run.classification.amountMicros * run.maxCalls !== run.maxCostMicros,
          )
        )
          return false;
        if (e.runs.reduce((n, run) => n + run.maxCalls!, 0) > 6) return false;
      } else if (e.runs.length > 4) return false;
      return e.totalMaxCostMicros === e.runs.reduce((sum, run) => sum + run.maxCostMicros, 0);
    }),
  );

export function replay(input: unknown): LLM {
  const parsed = recording.safeParse(Array.isArray(input) ? input : (input as { events?: unknown } | null)?.events);
  const events: AgentEvent[] = parsed.success
    ? parsed.data.map((e) => ({ ...e, replay: true }))
    : [
        {
          type: "error",
          code: "INVALID_REPLAY",
          message: "This recording is incomplete or invalid. Choose another recording.",
          replay: true,
        },
      ];
  return {
    replay: events,
    async *stream() {
      for (const event of events) if (event.type === "program_delta") yield event.text;
    },
  };
}
