import { expect, it, vi } from "vitest";
import {
  createOwnerInbox,
  ensureOwnerEmail,
  ownerInboxQuery,
  MonidClient,
  createQueryRunner,
} from "../../../src/core/monid";
import { Ledger } from "../../../src/core/ledger";
import { MemoryKV } from "../../../src/core/storage";
import type { ToolInput } from "../../../src/core/contracts";
import list from "../fixtures/i-agentmail-list-inboxes.json";
import create from "../fixtures/i-agentmail-create-inbox.json";
import send from "../fixtures/i-agentmail-send.json";
import finished from "../fixtures/r0-agentmail-list-inboxes.json";
import tagged from "../fixtures/tagged-runs.json";
import cards from "../fixtures/d2-email.json";

const ownerEmail = "owner@example.com";
const inboxId = "sender@example.com";
const ready = { status: "ready", inboxId };
const approved = { query: ownerInboxQuery(), maxCostMicros: 1_000_000, idempotencyKey: "setup-review" };
const copy = "Call (212) 555-0100 or info@example.com on 12/28/2026 or 2026-12-20. Order 12345678.";
const body = { subject: copy, text: copy };
const interactive = { mode: "interactive" } as const;
const inbox = { inboxId, state: "ACTIVE" };
const other = { inboxId: "another@example.com", state: "ACTIVE" };

// Model populated lists and paid replies using the inspect summaries and the captured free run.
function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("Unexpected request");
  });
  const kv = new MemoryKV();
  const client = new MonidClient({ apiKey: "fixture", fetch });
  const options = { client, kv, ownerEmail, confirmation: approved, dailyCapMicros: 1_001_000 };
  let seq = 0;
  function reply(...values: unknown[]) {
    for (const v of values) fetch.mockResolvedValueOnce(Response.json(v));
  }
  function listInboxes(...inboxes: (typeof inbox)[]) {
    reply(list, { ...finished, runId: "list-" + ++seq, output: { count: inboxes.length, inboxes } });
  }
  function calls() {
    return fetch.mock.calls
      .filter(([url]) => String(url).endsWith("/run"))
      .map(([, init]) => ({
        ...JSON.parse(String(init?.body)),
        key: new Headers(init?.headers).get("idempotency-key"),
      }));
  }
  function email(args: ToolInput = { body }, maxResults: number | undefined = 1) {
    const query = { tool: "agentmail/send-messages", args };
    const confirmation = { query, maxCostMicros: 1000, maxResults, idempotencyKey: "send-review" };
    return { query, confirmation, run: createQueryRunner({ ...options, confirmation }) };
  }
  return { options, fetch, reply, calls, listInboxes, email };
}

it("needs an owner first, then uses the current inspect price and a zero-cost read", async () => {
  const { options, fetch, reply, calls } = setup();
  expect(await ensureOwnerEmail({ ...options, ownerEmail: undefined })).toEqual({ status: "needs_owner_email" });
  expect(fetch).not.toHaveBeenCalled();
  reply(list, finished, { ...create, price: { ...create.price, amount: { value: 0.125, currency: "USD" } } });
  expect(await ensureOwnerEmail(options)).toEqual({
    status: "needs_inbox",
    price: { kind: "exact", amountMicros: 125000 },
  });
  expect(calls()).toMatchObject([{ endpoint: list.endpoint, maxCost: 0 }]);
  expect(await new Ledger(options.kv).list()).toMatchObject([{ reportedCostMicros: 0 }]);
});
it("remembers an active inbox across reordering, drops stale bindings and never buys a second inbox", async () => {
  const { options, listInboxes, reply, calls, email } = setup();
  listInboxes(inbox, other);
  expect(await ensureOwnerEmail(options)).toEqual(ready);
  listInboxes(other, inbox);
  expect(await ensureOwnerEmail(options)).toEqual(ready);
  listInboxes(other);
  expect(await ensureOwnerEmail(options)).toEqual({ status: "ready", inboxId: other.inboxId });
  listInboxes();
  reply(create, send);
  expect(await ensureOwnerEmail(options)).toMatchObject({ status: "needs_inbox" });
  const { run, query } = email();
  await expect(run(query, interactive)).rejects.toThrow(/email setup/);
  listInboxes({ ...inbox, state: "RELEASED" });
  await expect(createOwnerInbox(options)).rejects.toThrow(/unavailable/);
  expect(calls().every((c) => c.endpoint === list.endpoint)).toBe(true);
});
it("skips payment if an inbox appears after confirmation", async () => {
  const { options, listInboxes, reply, calls } = setup();
  listInboxes();
  reply(create);
  expect(await ensureOwnerEmail(options)).toMatchObject({ status: "needs_inbox" });
  listInboxes(inbox);
  expect(await createOwnerInbox(options)).toEqual({ state: ready });
  expect(calls().map((c) => c.maxCost)).toEqual([0, 0]);
});
it("charges once across double submission and records the reported charge independently of price", async () => {
  const { options, listInboxes, reply, calls } = setup();
  listInboxes();
  reply(create, {
    ...finished,
    runId: "purchase",
    endpoint: create.endpoint,
    price: create.price,
    output: { email: inboxId },
    billing: { reportedCost: { ...finished.billing.reportedCost, value: 999999 } },
  });
  const [a, b] = await Promise.all([createOwnerInbox(options), createOwnerInbox(options)]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({ state: ready, receipt: { maxCostMicros: 1000000, reportedCostMicros: 999999 } });
  listInboxes(inbox);
  expect(await createOwnerInbox(options)).toEqual({ state: ready });
  expect(calls().filter((c) => c.endpoint === create.endpoint)).toMatchObject([
    {
      key: approved.idempotencyKey,
      input: { body: { displayName: "Do Anything" } },
      maxCost: create.price.amount.value,
    },
  ]);
  expect(await new Ledger(options.kv).totalToday()).toBe(999999);
});
it("refuses a changed confirmation, new price, or insufficient cap", async () => {
  const { options, listInboxes, reply, calls } = setup();
  await expect(
    createOwnerInbox({
      ...options,
      confirmation: { ...approved, query: { ...approved.query, args: { body: { username: "someone" } } } },
    }),
  ).rejects.toThrow(/Confirm/);
  listInboxes();
  reply({ ...create, price: list.price });
  await expect(createOwnerInbox(options)).rejects.toThrow(/price changed/);
  listInboxes();
  reply(create);
  await expect(createOwnerInbox({ ...options, dailyCapMicros: 999999 })).rejects.toThrow(/daily/);
  expect(calls().map((c) => c.endpoint)).toEqual([list.endpoint, list.endpoint]);
});
it("never treats a failed, paid, or malformed lookup as permission to create", async () => {
  const { options, reply, calls } = setup();
  reply({ ...list, price: create.price });
  await expect(createOwnerInbox(options)).rejects.toThrow(/free inbox/);
  reply(list, { ...finished, output: { count: 1, inboxes: [] } });
  await expect(createOwnerInbox(options)).rejects.toThrow(/verify/);
  expect(calls()).toHaveLength(1);
});
it("routes only approved content to the owner and charges for one result", async () => {
  const { options, listInboxes, reply, calls, email } = setup();
  listInboxes(inbox);
  await ensureOwnerEmail(options);
  const { run, query } = email();
  reply(send, {
    ...finished,
    runId: "email",
    endpoint: send.endpoint,
    price: send.price,
    billing: null,
    cost: null,
    output: {},
  });
  const result = await run(query, interactive);
  expect(result.receipt).toMatchObject({ reportedCostMicros: null, maxCostMicros: 1000 });
  expect(calls()[1]).toMatchObject({ key: "send-review", endpoint: send.endpoint, maxCost: send.price.amount.value });
  expect(calls()[1].input).toEqual({ body: { ...body, to: ownerEmail, inboxId } });
  await expect(run(query, { mode: "preview" })).rejects.toThrow(/confirmation/);
});
it("requires readiness, confirmation, interactive mode and exactly one result", async () => {
  const { options, listInboxes, reply, calls, email } = setup();
  const { run, query, confirmation } = email();
  reply(send);
  await expect(run(query, interactive)).rejects.toThrow(/setup/);
  listInboxes(inbox);
  await ensureOwnerEmail(options);
  reply(send, send, send, send, send);
  await expect(
    createQueryRunner({ ...options, ownerEmail: "changed@example.com", confirmation })(query, interactive),
  ).rejects.toThrow(/setup/);
  await expect(createQueryRunner({ ...options, confirmation: undefined })(query, interactive)).rejects.toThrow(
    /confirmation/,
  );
  await expect(
    createQueryRunner({ ...options, confirmation: { ...confirmation, maxResults: undefined } })(query, interactive),
  ).rejects.toThrow(/maxResults/);
  await expect(email({ body }, 2).run(query, interactive)).rejects.toThrow(/maxResults/);
  await expect(
    createQueryRunner({
      ...options,
      confirmation,
      pin: { query, id: "pin", maxCostMicros: 1000, dailyCapMicros: 1000 },
    })(query, { mode: "widget-refresh" }),
  ).rejects.toThrow(/confirmation/);
  expect(calls()).toHaveLength(1);
});
it.each(["to", "inboxId", "cc", "bcc", "replyTo", "html", "attachments", "labels", "headers"])(
  "refuses caller-supplied %s",
  async (field) => {
    const { options, listInboxes, reply, calls, email } = setup();
    listInboxes(inbox);
    await ensureOwnerEmail(options);
    const { run, query } = email({ body: { ...body, [field]: field === "inboxId" ? inboxId : ownerEmail } });
    reply(send);
    await expect(run(query, interactive)).rejects.toThrow(new RegExp("body[.]" + field + ".*only body"));
    expect(calls()).toHaveLength(1);
  },
);
it("enforces both live schema lengths and rejects header injection", async () => {
  const { options, listInboxes, reply, calls, email } = setup();
  listInboxes(inbox);
  await ensureOwnerEmail(options);
  for (const fields of [
    { subject: "s".repeat(999) },
    { text: "t".repeat(400001) },
    { subject: "ok\r\nBcc: other@example.com" },
  ]) {
    const { run, query } = email({ body: { ...body, ...fields } });
    reply(send);
    await expect(run(query, interactive)).rejects.toThrow(/characters/);
  }
  expect(calls()).toHaveLength(1);
});
it("blocks generic creation, draft sends and paid reads while allowing free reads", async () => {
  const { options, reply, calls } = setup();
  const draft = cards.items.find((card) => card.provider === "agentmail" && card.endpoint.startsWith("/send-drafts"))!;
  for (const tool of [create, { ...send, endpoint: draft.endpoint }, { ...list, price: create.price }]) {
    const query = { tool: tool.provider + tool.endpoint, args: approved.query.args };
    reply(tool);
    await expect(
      createQueryRunner({ ...options, confirmation: { ...approved, query } })(query, interactive),
    ).rejects.toThrow(/email setup/);
  }
  reply(list, finished);
  const read = createQueryRunner({ ...options, confirmation: undefined });
  expect((await read({ tool: "agentmail/list-inboxes", args: {} }, interactive)).data).toEqual(finished.output);
  expect(calls()).toHaveLength(1);
});

it("blocks a second paid inbox across confirmation keys until the pending run settles", async () => {
  const { options, fetch, reply, calls, listInboxes } = setup();
  options.dailyCapMicros = 3_000_000;
  const running = { runId: "new-inbox", status: "RUNNING" };
  listInboxes();
  reply(create);
  fetch.mockResolvedValueOnce(Response.json(running, { status: 202, headers: { "Retry-After": "60" } }));
  await expect(createOwnerInbox(options)).rejects.toMatchObject({ code: "TIMEOUT", runId: running.runId });
  const second = { ...options, confirmation: { ...approved, idempotencyKey: "new-review" } };
  reply(running, running);
  await expect(ensureOwnerEmail(options)).resolves.toEqual({ status: "pending_inbox" });
  await expect(createOwnerInbox(second)).rejects.toMatchObject({
    code: "INBOX_PENDING",
    message: "Inbox creation is still pending. Check again in a moment.",
  });
  expect((await new Ledger(options.kv).list()).filter((row) => row.endpoint === create.endpoint)).toMatchObject([
    { status: "RUNNING", reportedCostMicros: null },
  ]);
  reply({
    ...finished,
    endpoint: create.endpoint,
    runId: running.runId,
    output: { email: inboxId },
    billing: { reportedCost: { ...finished.billing.reportedCost, value: 1_000_000 } },
  });
  listInboxes(inbox);
  await expect(createOwnerInbox(second)).resolves.toEqual({ state: ready });
  expect(calls().filter((row) => row.endpoint === create.endpoint)).toHaveLength(1);
  expect(await new Ledger(options.kv).totalToday()).toBe(1_000_000);
});

async function losePurchaseResponse() {
  const fixture = setup();
  const { listInboxes, reply, fetch, options } = fixture;
  listInboxes();
  reply(create);
  fetch.mockRejectedValueOnce(new TypeError("Connection closed"));
  await expect(createOwnerInbox(options)).rejects.toMatchObject({ code: "NETWORK", runId: undefined });
  const ledger = new Ledger(options.kv);
  expect(await ledger.reservation(approved.query.tool)).toMatchObject({ id: approved.idempotencyKey });
  const retry = { ...options, confirmation: { ...approved, idempotencyKey: "new-confirmation" } };
  return {
    ...fixture,
    ledger,
    retry,
    purchases: () => fixture.calls().filter((row) => row.endpoint === create.endpoint),
  };
}

it("recovers a lost create response from a listed inbox even days later without inventing a charge", async () => {
  const { listInboxes, options, ledger, purchases, fetch } = await losePurchaseResponse();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * 86_400_000);
  try {
    listInboxes(inbox);
    expect(await ensureOwnerEmail(options)).toEqual(ready);
    expect(await ledger.reservation(approved.query.tool)).toBeUndefined();
    expect((await ledger.list()).some((row) => row.endpoint === create.endpoint)).toBe(false);
    expect(purchases()).toHaveLength(1);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "GET")).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it("waits for visibility, releases an unmatched hold and retries only with the original key", async () => {
  const { listInboxes, reply, options, ledger, purchases, retry } = await losePurchaseResponse();
  listInboxes();
  reply({ items: [] });
  await expect(createOwnerInbox(retry)).rejects.toMatchObject({ code: "INBOX_PENDING" });
  expect(purchases()).toHaveLength(1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121_000);
  try {
    listInboxes();
    reply({ items: [] }, create);
    expect(await ensureOwnerEmail(options)).toMatchObject({ status: "needs_inbox" });
    expect(await ledger.reservation(approved.query.tool)).toBeUndefined();
    expect(await ledger.committedToday()).toBe(0);
    listInboxes();
    reply({ items: [] }, create, {
      ...finished,
      runId: "retry",
      endpoint: create.endpoint,
      output: { email: inboxId },
      billing: null,
      cost: create.price.amount,
    });
    expect((await createOwnerInbox(retry)).state).toEqual(ready);
    expect(purchases().map((row) => row.key)).toEqual([approved.idempotencyKey, approved.idempotencyKey]);
    expect(await ledger.totalToday()).toBe(approved.maxCostMicros);
  } finally {
    clock.mockRestore();
  }
});

it("finds an unacknowledged running purchase on the next tagged page and never submits another", async () => {
  const { listInboxes, reply, options, ledger, purchases, retry, fetch } = await losePurchaseResponse();
  const createdAt = new Date().toISOString();
  const run = {
    ...finished,
    createdAt,
    runId: "lost",
    endpoint: create.endpoint,
    tag: "raycast-do-anything",
    status: "RUNNING",
    billing: null,
    cost: null,
  };
  listInboxes();
  reply(
    { items: [{ ...finished, createdAt }], cursor: "next" },
    { items: [{ ...tagged.items[0], createdAt, runId: run.runId, status: run.status, completedAt: null }] },
    run,
    run,
  );
  expect(await ensureOwnerEmail(options)).toEqual({ status: "pending_inbox" });
  await expect(createOwnerInbox(retry)).rejects.toMatchObject({ code: "INBOX_PENDING" });
  expect(
    fetch.mock.calls.filter(([, init]) => init?.method === "GET").map(([url]) => String(url).split("/v1/")[1]),
  ).toEqual(["runs?tag=raycast-do-anything", "runs?tag=raycast-do-anything&cursor=next", "runs/lost", "runs/lost"]);
  expect((await ledger.reservation(approved.query.tool))?.pending?.runId).toBe("lost");
  expect(purchases()).toHaveLength(1);
});

it("uses a completed purchase from tagged history when the inbox list is delayed", async () => {
  const { listInboxes, reply, options, ledger, purchases } = await losePurchaseResponse();
  const run = {
    ...finished,
    createdAt: new Date().toISOString(),
    runId: "found",
    endpoint: create.endpoint,
    tag: "raycast-do-anything",
    billing: null,
    cost: create.price.amount,
    output: { email: inboxId },
  };
  listInboxes();
  reply({ items: [run] }, run);
  expect(await ensureOwnerEmail(options)).toEqual(ready);
  expect(await ledger.reservation(approved.query.tool)).toBeUndefined();
  expect(await ledger.totalToday()).toBe(approved.maxCostMicros);
  expect(purchases()).toHaveLength(1);
});

it("keeps the reservation when history cannot be verified after the window", async () => {
  const { listInboxes, reply, options, ledger, purchases } = await losePurchaseResponse();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121_000);
  try {
    listInboxes();
    reply({ items: [{}] });
    await expect(ensureOwnerEmail(options)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(await ledger.reservation(approved.query.tool)).toBeDefined();
    expect(purchases()).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

async function pendingCreation() {
  const fixture = setup();
  const { listInboxes, reply, fetch, options, calls } = fixture;
  options.dailyCapMicros = 3_000_000;
  const running = { runId: "c1", status: "RUNNING" };
  listInboxes();
  reply(create);
  fetch.mockResolvedValueOnce(Response.json(running, { status: 202, headers: { "Retry-After": "60" } }));
  await expect(createOwnerInbox(options)).rejects.toMatchObject({ code: "TIMEOUT", runId: "c1" });
  reply(running);
  expect(await ensureOwnerEmail(options)).toEqual({ status: "pending_inbox" });
  const completed = {
    ...tagged.items[0],
    runId: running.runId,
    completedAt: new Date().toISOString(),
    output: { email: inboxId },
  };
  const retry = { ...options, confirmation: { ...approved, idempotencyKey: "second" } };
  return { ...fixture, completed, retry, purchases: () => calls().filter((row) => row.endpoint === create.endpoint) };
}

it("binds a completed pending run during inbox list lag and prevents a second paid POST", async () => {
  const { options, reply, listInboxes, completed, retry, purchases } = await pendingCreation();
  reply(completed);
  expect(await ensureOwnerEmail(options)).toEqual(ready);
  listInboxes();
  expect(await createOwnerInbox(retry)).toEqual({ state: ready });
  expect(purchases()).toHaveLength(1);
  expect(await new Ledger(options.kv).totalToday()).toBe(approved.maxCostMicros);
});

it("recovers the create output even if another screen reconciles the receipt first", async () => {
  const { options, reply, listInboxes, completed, retry, purchases } = await pendingCreation();
  reply(completed);
  await new Ledger(options.kv, options.client).reconcile();
  listInboxes();
  reply(completed);
  expect(await createOwnerInbox(retry)).toEqual({ state: ready });
  expect(purchases()).toHaveLength(1);
});

it("requires both an empty list and an empty completed run after the visibility window", async () => {
  const { options, reply, listInboxes, completed, retry, purchases } = await pendingCreation();
  const empty = { ...completed, output: {} };
  reply(empty);
  expect(await ensureOwnerEmail(options)).toEqual({ status: "pending_inbox" });
  listInboxes();
  reply(empty);
  await expect(createOwnerInbox(retry)).rejects.toMatchObject({ code: "INBOX_PENDING" });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121_000);
  try {
    listInboxes();
    reply(empty, create);
    expect(await ensureOwnerEmail(options)).toMatchObject({ status: "needs_inbox" });
    listInboxes();
    reply(completed);
    expect(await createOwnerInbox(retry)).toEqual({ state: ready });
    expect(purchases()).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it("does not repeat a synchronous purchase if the list is empty and the run still has the inbox", async () => {
  const { options, reply, listInboxes, calls } = setup();
  options.dailyCapMicros = 3_000_000;
  const run = { ...tagged.items[0], output: { email: inboxId }, completedAt: new Date().toISOString() };
  listInboxes();
  reply(create, run);
  expect((await createOwnerInbox(options)).state).toEqual(ready);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121_000);
  try {
    listInboxes();
    reply(run);
    expect(await createOwnerInbox({ ...options, confirmation: { ...approved, idempotencyKey: "second" } })).toEqual({
      state: ready,
    });
    expect(calls().filter((row) => row.endpoint === create.endpoint)).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it("excludes older tagged creates even one millisecond beyond the clock allowance", async () => {
  const { options, reply, fetch } = setup();
  const identity = { provider: create.provider, endpoint: create.endpoint };
  const row = tagged.items[0];
  const created = Date.parse(row.createdAt);
  reply(tagged, tagged);
  expect(await options.client.findRun(identity, created + 5001)).toBeUndefined();
  expect(await options.client.findRun(identity, created + 5000)).toBe(row.runId);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("checks a lost purchase again if a previously listed inbox disappears", async () => {
  const { listInboxes, options, reply, purchases, retry } = await losePurchaseResponse();
  listInboxes(inbox);
  expect(await ensureOwnerEmail(options)).toEqual(ready);
  const row = { ...tagged.items[0], createdAt: new Date().toISOString() };
  listInboxes();
  reply({ items: [row] }, { ...row, output: { email: inboxId } });
  expect(await createOwnerInbox(retry)).toEqual({ state: ready });
  expect(purchases()).toHaveLength(1);
});

it("blocks a purchase that races a completed receipt during the price check", async () => {
  const { listInboxes, options, fetch, calls } = setup();
  options.dailyCapMicros = 3_000_000;
  listInboxes();
  fetch.mockImplementationOnce(async () => {
    await new Ledger(options.kv).append({
      provider: create.provider,
      endpoint: create.endpoint,
      runId: "parallel",
      status: "COMPLETED",
      source: "live",
      reportedCostMicros: approved.maxCostMicros,
      maxCostMicros: approved.maxCostMicros,
      startedAt: Date.now(),
      finishedAt: Date.now(),
    });
    return Response.json(create);
  });
  await expect(createOwnerInbox(options)).rejects.toMatchObject({ code: "INBOX_PENDING" });
  expect(calls().filter((row) => row.endpoint === create.endpoint)).toHaveLength(0);
});
