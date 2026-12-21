import { expect, it } from "vitest";
import { planPin } from "../../src/pins/program";
import { flightProgram } from "../render/flights";
import type { PinRecord } from "../../src/pins/store";

const record: PinRecord = {
  id: "watch",
  title: "Flights",
  programText: flightProgram,
  createdAt: 1,
  intervalSeconds: 900,
  paid: null,
  tools: [
    {
      provider: "mrscraper",
      endpoint: "/google/flights",
      title: "Flights",
      description: "Find flights",
      inputSchema: {},
      price: null,
      method: "POST",
    },
  ],
};

it("plans a saved rich flight watch without running the query", async () => {
  const plan = await planPin(record);
  expect(plan.queries).toEqual([
    {
      tool: "mrscraper/google/flights",
      args: { body: { origin: "JFK", destination: "SFO", type: "OW", date: "2027-01-15", country: "us" } },
    },
  ]);
});

it("rejects an unknown component or metadata as a pin screen", async () => {
  for (const programText of ['root = Detail("Guide","Body",[Mystery()])', 'root = Tag("Tag","Blue")'])
    await expect(planPin({ ...record, programText })).rejects.toThrow();
});
