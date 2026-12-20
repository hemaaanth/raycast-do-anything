import { expect, it, vi } from "vitest";
import { Ledger } from "../../../src/core/ledger";
import { createOwnerAssignment, createQueryRunner, ensureOwnerImessage, MonidClient } from "../../../src/core/monid";
import { MemoryKV } from "../../../src/core/storage";
import assign from "../fixtures/i-photon-assign-create.json";
import list from "../fixtures/i-photon-assignments-list.json";
import user from "../fixtures/i-photon-users-create.json";
import space from "../fixtures/i-photon-spaces-create.json";
import send from "../fixtures/i-photon-send.json";
import finished from "../fixtures/r0-photon-platforms-list.json";
import weather from "../fixtures/i-weather.json";

// Provider outputs below are simulations based on the captured inspect summaries.
// No real owner assignment or outbound message was created.
const ownerHandle = "owner@example.com";
const assignedPhoneNumber = "+12025550101";
const row = { handle: ownerHandle, assignmentId: "fixture", assignedPhoneNumber, optIn: { state: "pending" } };
const optedIn = { ...row, optIn: { state: "received" } };
const platform = "imessage";
const agent = { platform, id: "pho_usr_agent", kind: "agent", handle: assignedPhoneNumber };
const person = { platform, id: "pho_usr_owner", kind: "human", handle: ownerHandle };
const room = { platform, id: "pho_spc_direct", kind: "direct", participantIds: [agent.id, person.id] };
const content = {
  type: "text",
  format: "plain",
  text: "Call (212) 555-0100 or info@example.com on 12/28/2026 or 2026-12-20. Order 12345678.",
};
const query = {
  tool: "photon/messages/send",
  args: { body: { content, spaceId: "ignored", senderId: "ignored" } },
};
const confirmation = { query, maxCostMicros: 0, idempotencyKey: "review-send" };
function setup() {
  const kv = new MemoryKV();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("unexpected request");
  });
  const client = new MonidClient({ apiKey: "fixture", fetch });
  let n = 0;
  function reply(tool: { endpoint: string }, output: unknown, error?: string) {
    const providerResponse = error ? { httpStatus: 409, error: { code: error } } : finished.providerResponse;
    fetch
      .mockResolvedValueOnce(Response.json(tool))
      .mockResolvedValueOnce(
        Response.json(
          { ...finished, endpoint: tool.endpoint, output, providerResponse, runId: "test-" + ++n },
          { status: providerResponse.httpStatus, headers: { "Retry-After": "0" } },
        ),
      );
  }
  const requests = () =>
    fetch.mock.calls.filter(([url]) => String(url).endsWith("/run")).map(([, init]) => JSON.parse(String(init?.body)));
  const options = { client, kv, ownerHandle, idempotencyKey: "confirm-assignment" };
  const runner = createQueryRunner({ client, kv, confirmation, dailyCapMicros: 0, ownerEmail: ownerHandle });
  return { fetch, options, runner, reply, requests };
}
it("requires setup and opt-in, verifies the two participants, and drops supplied message routing", async () => {
  const { options, fetch, runner, reply, requests } = setup();
  expect(await ensureOwnerImessage({ ...options, ownerHandle: undefined })).toEqual({ state: "needs_owner_handle" });
  expect(await ensureOwnerImessage(options)).toEqual({ state: "needs_assignment" });
  expect(fetch).not.toHaveBeenCalled();
  reply(assign, row);
  expect(await createOwnerAssignment(options)).toEqual({ state: "waiting_for_owner_text", assignedPhoneNumber });
  fetch.mockResolvedValueOnce(Response.json(send));
  await expect(runner(query, { mode: "interactive" })).rejects.toThrow(/setup/);
  reply(list, { assignments: [optedIn] });
  reply(user, agent);
  reply(user, person);
  reply(space, room);
  expect(await ensureOwnerImessage(options)).toEqual({
    state: "ready",
    spaceId: room.id,
    senderId: agent.id,
    assignedPhoneNumber,
  });
  reply(send, {});
  const result = await runner(query, { mode: "interactive" });
  expect(result.receipt?.reportedCostMicros).toBe(0);
  const calls = requests();
  expect(calls.every((call) => call.maxCost === 0)).toBe(true);
  expect(calls.map((call) => call.input.body)).toEqual([
    { handle: ownerHandle },
    { includeReleased: false, pageSize: 200 },
    { platform, handle: assignedPhoneNumber },
    { platform, handle: ownerHandle },
    { platform, participantIds: room.participantIds },
    { spaceId: room.id, senderId: agent.id, content },
  ]);
  expect(await new Ledger(options.kv).list()).toHaveLength(6);
  expect(await ensureOwnerImessage({ ...options, ownerHandle: "changed@example.com" })).toEqual({
    state: "needs_assignment",
  });
  expect(await ensureOwnerImessage(options)).toEqual({ state: "needs_assignment" });
});
it("recovers from project initialization and looks up the exact active owner on conflict", async () => {
  const { options, reply, requests } = setup();
  reply(assign, null, "PROJECT_INITIALIZING");
  reply(assign, null, "ASSIGNMENT_EXISTS");
  reply(list, { assignments: [{ ...row, handle: "other@example.com", assignedPhoneNumber: "+12025550102" }, row] });
  expect(await createOwnerAssignment(options)).toEqual({ state: "waiting_for_owner_text", assignedPhoneNumber });
  expect(requests().map((call) => call.endpoint)).toEqual([assign.endpoint, assign.endpoint, list.endpoint]);
});
it("rejects a room with an unexpected participant", async () => {
  const { options, reply } = setup();
  reply(assign, optedIn);
  reply(user, agent);
  reply(user, person);
  reply(space, { ...room, participantIds: [agent.id, "pho_usr_stranger"] });
  await expect(createOwnerAssignment(options)).rejects.toThrow(/participants/);
});
it("blocks nonzero setup prices and forbids generic routing calls", async () => {
  const { options, fetch, requests } = setup();
  fetch.mockResolvedValueOnce(Response.json({ ...assign, price: weather.price }));
  await expect(createOwnerAssignment(options)).rejects.toThrow(/free/);
  for (const tool of [assign, user, space]) {
    fetch.mockResolvedValueOnce(Response.json(tool));
    const q = { tool: tool.provider + tool.endpoint, args: { body: { handle: ownerHandle } } };
    const run = createQueryRunner({
      ...options,
      ownerEmail: ownerHandle,
      confirmation: { ...confirmation, query: q },
      dailyCapMicros: 0,
    });
    await expect(run(q, { mode: "interactive" })).rejects.toThrow(/setup/);
  }
  expect(requests()).toHaveLength(0);
});

it("refuses additional iMessage fields before sending", async () => {
  const { fetch, options, requests } = setup();
  for (const body of [{ content, peer: "unknown" }, { content: { ...content, members: ["other"] } }]) {
    fetch.mockResolvedValueOnce(Response.json(send));
    const q = { tool: query.tool, args: { body } };
    const run = createQueryRunner({ ...options, dailyCapMicros: 0, confirmation: { ...confirmation, query: q } });
    await expect(run(q, { mode: "interactive" })).rejects.toThrow(/body[.](peer|content)/);
  }
  expect(requests()).toHaveLength(0);
});
