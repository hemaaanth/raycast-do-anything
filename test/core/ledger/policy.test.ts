import { expect, it, vi } from "vitest";
import { assertSendPolicy, ownerIdentity, isAction } from "../../../src/core/ledger";
import { MonidClient, createQueryRunner, ensureOwnerEmail, ensureOwnerImessage } from "../../../src/core/monid";
import { MemoryKV } from "../../../src/core/storage";
import sms from "../fixtures/i-agentline-send.json";
import finished from "../fixtures/r0-agentmail-list-inboxes.json";

it("rejects non-ASCII lookalikes before folding and sends only preference values", async () => {
  const ownerEmail = "Kate@example.com";
  const fake = "Kate@example.com";
  const kv = new MemoryKV();
  const fetch = vi.fn<typeof globalThis.fetch>();
  const client = new MonidClient({ apiKey: "fixture", fetch });
  expect(ownerIdentity("kate@example.com", { ownerEmail: fake })).toBeUndefined();
  expect(ownerIdentity("+1２025550101", { ownerPhone: "+12025550101" })).toBeUndefined();
  expect(await ensureOwnerEmail({ kv, client, ownerEmail: fake })).toEqual({ status: "needs_owner_email" });
  expect(await ensureOwnerImessage({ kv, client, ownerHandle: fake })).toEqual({ state: "needs_owner_handle" });
  expect(fetch).not.toHaveBeenCalled();
  const tool = { ...sms, provider: "fixture", endpoint: "/send-email", categories: ["agentic-email"] };
  async function run(to: string) {
    const query = { tool: tool.provider + tool.endpoint, args: { body: { to } } };
    const confirmation = { query, idempotencyKey: "fixture", maxCostMicros: 20000 };
    return createQueryRunner({ client, kv, confirmation, ownerEmail, dailyCapMicros: 20000 })(query, {
      mode: "interactive",
    });
  }
  fetch.mockResolvedValueOnce(Response.json(tool));
  await expect(run(fake)).rejects.toThrow(/configured/);
  expect(fetch).toHaveBeenCalledOnce();
  fetch
    .mockResolvedValueOnce(Response.json(tool))
    .mockResolvedValueOnce(Response.json({ ...finished, provider: tool.provider, endpoint: tool.endpoint }));
  await run(" kate@example.com ");
  expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).input.body.to).toBe(ownerEmail);
});

it("detects send, create and buy across camelCase and separator boundaries", () => {
  for (const endpoint of [
    "/sendEmail",
    "/Actions/CreateInbox",
    "/BUY_product",
    "/api/BUYNow",
    "/bulkSendSMS",
    "/bulk_create",
    "/shop-buy-item",
    "/buy/ticket",
  ]) {
    expect(isAction({ endpoint })).toBe(true);
  }
  expect(isAction({ endpoint: "/senderLookups" })).toBe(false);
  expect(isAction({ endpoint: "/buyerHistory" })).toBe(false);
});

it("rejects every additional generic send field and nested routing before a run", async () => {
  const ownerEmail = "owner@example.com";
  const tool = { ...sms, provider: "fixture", endpoint: "/send-email", categories: ["agentic-email"] };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(tool));
  const client = new MonidClient({ apiKey: "fixture", fetch });
  const kv = new MemoryKV();
  const body = { to: ownerEmail, subject: "Subject", text: "Message" };
  const extras = [
    "recipientEmail",
    "emailAddress",
    "toAddress",
    "sendTo",
    "phoneNumber",
    "h:Reply-To",
    "reply_to",
    "from",
    "dst",
    "recipientList",
    "peer",
    "members",
    "listId",
    "groupId",
    "conversation_id",
    "unknown",
  ];
  const inputs = [
    ...["evil%40example.com", "evil&#64;example.com", "x [at] example.com", [ownerEmail], "+1 202 555 0101"].map(
      (to) => ({ body: { ...body, to } }),
    ),
    { body: { ...body, message: [{ bcc: "other@example.com" }] } },
    ...extras.map((field) => ({ body: { ...body, [field]: "untrusted" } })),
    { body: { ...body, recipientEmail: "other@example.com" } },
    { body: { ...body, handle: ownerEmail } },
    { body: { ...body, content: { recipient: ownerEmail } } },
    { body: { ...body, message: [{ to: ownerEmail }] } },
    { body, queryParams: { forward: "untrusted" } },
    { body, pathParams: { target: "untrusted" } },
  ];
  for (const args of inputs) {
    const query = { tool: tool.provider + tool.endpoint, args };
    const confirmation = { query, idempotencyKey: "review", maxCostMicros: 20000 };
    await expect(
      createQueryRunner({ client, kv, ownerEmail, confirmation, dailyCapMicros: 20000 })(query, {
        mode: "interactive",
      }),
    ).rejects.toMatchObject({ name: "SendPolicyError", code: "BLOCKED" });
  }
  expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/inspect"))).toBe(true);
});

it("checks non-GET contacts in nested routing fields even for an unknown action name", async () => {
  const ownerEmail = "owner@example.com";
  const ownerPhone = "+12025550101";
  const tool = {
    ...sms,
    provider: "fixture",
    endpoint: "/relay",
    description: "Message dispatch",
    summary: "Message dispatch",
    categories: [],
    price: { type: "PER_CALL", amount: { value: 0, currency: "USD" } },
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(tool));
  const client = new MonidClient({ apiKey: "fixture", fetch });
  const kv = new MemoryKV();
  const run = createQueryRunner({ client, kv, ownerEmail, ownerPhone, dailyCapMicros: 0 });
  const send = (args: Record<string, unknown>) => run({ tool: "fixture/relay", args }, { mode: "interactive" });
  for (const endpoint of [
    "/sendmessage",
    "/SENDEMAIL",
    "/sendsms",
    "/sendMessage",
    "/forwardmail",
    "/chat.postMessage",
    "/conversations.reply",
    "/sendnotification",
    "/sendvoicemail",
    "/v1/sendletters",
  ])
    expect(isAction({ endpoint })).toBe(true);
  for (const input of [
    { body: { to: "other@example.com" } },
    { body: { nested: [{ bcc: ["other@example.com"] }] } },
    { queryParams: { recipientId: "other@example.com" } },
    { pathParams: { phoneNumber: "+12025550102" } },
    { body: { payload: { to: "+1 (202) 555-0102" } } },
    { body: { "h:Reply-To": "other@example.com" } },
    { body: { sendTo: "other@example.com" } },
    { body: { destination: "other@example.com" } },
    { body: { toAddress: "other@example.com" } },
  ]) {
    await expect(send(input)).rejects.toMatchObject({ name: "SendPolicyError", code: "BLOCKED" });
  }
  for (const body of [{ to: ownerEmail }, { handle: ownerPhone }])
    await expect(send({ body })).rejects.toThrow(/confirmation/);
  expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/inspect"))).toBe(true);
});

it("keeps non-contact routes, dates, coordinates and search text out of message policy", () => {
  const flight = { origin: "ewr", destination: "sfo", date: "2026-12-21" };
  const tool = {
    method: "POST",
    provider: "jinko",
    endpoint: "/flights/schedule",
    title: "Flights",
    description: "",
    inputSchema: {},
    price: null,
  };
  for (const body of [
    flight,
    { ...flight, origin_type: "airport", destination_type: "airport", return_date: "2026-12-28" },
    { from: "EWR", to: "SFO", notes: "Call +12025550102", id: "12345678" },
    { from: "2026-12-20", to: "12/28/2026", destination: "airport" },
  ])
    expect(assertSendPolicy(tool, { body }, {})).toBe(false);
  expect(
    assertSendPolicy(
      { ...tool, provider: "crawl4ai", endpoint: "/open-meteo/forecast" },
      { body: { latitude: "40.712776", longitude: "-74.005974" } },
      {},
    ),
  ).toBe(false);
  expect(
    assertSendPolicy(
      { ...tool, provider: "exa", endpoint: "/search" },
      { body: { query: "RTX 4090 2025 benchmarks" } },
      {},
    ),
  ).toBe(false);
  expect(() => assertSendPolicy(tool, { body: { ...flight, rows: [{ bcc: "other@example.com" }] } }, {})).toThrow(
    /contact.*body.rows.0.bcc/,
  );
});
