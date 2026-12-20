import { expect, it, vi } from "vitest";
import { checkContacts, ownerIdentity, isAction } from "../../../src/core/ledger";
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
  const extras = ["recipientEmail", "emailAddress", "toAddress", "sendTo", "phoneNumber", "h:Reply-To", "unknown"];
  const inputs = [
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

it("checks non-GET contacts in deep keys and values even for an unknown action name", async () => {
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
    "/sendnotification",
    "/sendvoicemail",
    "/v1/sendletters",
  ])
    expect(isAction({ endpoint })).toBe(true);
  for (const input of [
    { body: { to: "other@example.com" } },
    { body: { nested: [{ notes: ["Copied to other@example.com."] }] } },
    { queryParams: { ["other@example.com"]: "x" } },
    { pathParams: { ["+12025550102"]: "x" } },
    { body: { payload: { note: "Call +1 (202) 555-0102 now" } } },
    { body: { opaque: [{ ident: 2025550102 }] } },
    { body: { text: "owner@example.com, other@example.com" } },
    { body: { text: "Send to Kate@example.com" } },
    { body: { a: [{ recipientId: "hidden" }] } },
    { body: { "h:Reply-To": "hidden" } },
    { body: { sendTo: "hidden" } },
    { body: { destination: "abc" } },
    { body: { phoneNumber: "hidden" } },
    { body: { toAddress: "hidden" } },
  ]) {
    await expect(send(input)).rejects.toMatchObject({ name: "SendPolicyError", code: "BLOCKED" });
  }
  for (const body of [{ to: ownerEmail }, { handle: ownerPhone }])
    await expect(send({ body })).rejects.toThrow(/confirmation/);
  expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/inspect"))).toBe(true);
});

it("allows airport routes and ISO dates while still checking their other fields", () => {
  const route = { origin: "JFK", destination: "LAX", date: "2026-12-21" };
  expect(checkContacts({ body: route }, {})).toBe(false);
  expect(() => checkContacts({ body: { ...route, notes: "Call +12025550102" } }, {})).toThrow(/configured/);
});
