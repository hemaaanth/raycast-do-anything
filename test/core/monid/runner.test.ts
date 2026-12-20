import { expect, it, vi } from "vitest";
import { createQueryRunner, MonidClient, receiptFor } from "../../../src/core/monid";
import { Ledger, assertSendPolicy } from "../../../src/core/ledger";
import { MemoryKV } from "../../../src/core/storage";
import finished from "../fixtures/r0-photon-platforms-list.json";
import free from "../fixtures/i-photon-platforms-list.json";
import weather from "../fixtures/i-weather.json";
import maps from "../fixtures/i-maps.json";
import mail from "../fixtures/i-agentmail-send.json";
import sms from "../fixtures/i-agentline-send.json";
import photon from "../fixtures/i-photon-send.json";
import assign from "../fixtures/i-photon-assign-create.json";

const ownerEmail = "owner@example.com";
const kvSetup = () => {
  const kv = new MemoryKV();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("unexpected request");
  });
  const client = new MonidClient({ apiKey: "fixture", fetch });
  return { kv, fetch, client, dailyCapMicros: 1000, ownerEmail };
};
const interactive = { mode: "interactive" } as const;
const widget = { mode: "widget-refresh" } as const;
const preview = { mode: "preview" } as const;
const query = { tool: weather.provider + weather.endpoint, args: { body: { days: 2, place: "London" } } };
const pin = { query, id: "pin-1", maxCostMicros: 950, dailyCapMicros: 950 };
const confirmation = { query, maxCostMicros: 950, idempotencyKey: "review" };
const result = {
  ...finished,
  provider: weather.provider,
  endpoint: weather.endpoint,
  price: weather.price,
  billing: undefined,
};

it("never contacts Monid on preview, including misses", async () => {
  const options = kvSetup();
  const runner = createQueryRunner(options);
  await expect(runner(query, preview)).rejects.toThrow(/No saved/);
  await expect(runner(query, widget)).rejects.toThrow(/Approve/);
  expect(options.fetch).not.toHaveBeenCalled();
});
it("serves canonical cache hits and keeps missing billing null even with top-level cost", async () => {
  const options = kvSetup();
  options.fetch.mockResolvedValueOnce(Response.json(weather)).mockResolvedValueOnce(Response.json(result));
  const runner = createQueryRunner({ ...options, confirmation });
  const live = await runner(query, interactive);
  expect(live.receipt?.reportedCostMicros).toBeNull();
  expect(await runner({ ...query, args: { body: { place: "London", days: 2 } } }, preview)).toEqual({
    ...live,
    fromCache: true,
  });
  expect(options.fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(options.fetch.mock.calls[1][1]?.body)).maxCost).toBe(weather.price.amount.value);
});
it("binds the price and arguments to the review", async () => {
  const options = kvSetup();
  const runner = createQueryRunner({ ...options, confirmation });
  await expect(runner({ ...query, args: {} }, interactive)).rejects.toThrow(/confirmation/);
  options.fetch.mockResolvedValueOnce(Response.json({ ...weather, price: free.price }));
  await expect(runner(query, interactive)).rejects.toThrow(/price changed/);
  expect(options.fetch).toHaveBeenCalledOnce();
});
it("refreshes only with a matching price and within both caps", async () => {
  const options = kvSetup();
  options.fetch
    .mockResolvedValueOnce(Response.json(weather))
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json(weather))
    .mockResolvedValueOnce(Response.json({ ...weather, price: free.price }));
  const runner = createQueryRunner({ ...options, pin, dailyCapMicros: 5000 });
  expect((await runner(query, widget)).fromCache).toBe(false);
  expect((await runner(query, widget)).fromCache).toBe(true);
  expect((await runner(query, widget)).fromCache).toBe(true);
  expect(options.fetch).toHaveBeenCalledTimes(4);
});
it("keeps one reservation across lost replies and reuses the idempotency key", async () => {
  const options = kvSetup();
  options.fetch
    .mockResolvedValueOnce(Response.json(weather))
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json(weather))
    .mockResolvedValueOnce(Response.json(weather))
    .mockResolvedValueOnce(Response.json(result));
  const runner = createQueryRunner({ ...options, confirmation });
  await expect(runner(query, interactive)).rejects.toMatchObject({ code: "NETWORK" });
  await expect(createQueryRunner({ ...options, pin })(query, widget)).rejects.toThrow(/daily/);
  await runner(query, interactive);
  const posts = options.fetch.mock.calls.filter(([url]) => String(url).endsWith("/run"));
  expect(posts.map(([, opts]) => new Headers(opts?.headers).get("idempotency-key"))).toEqual(["review", "review"]);
});
it("records actual resources and charges even on provider failures", async () => {
  const options = kvSetup();
  options.fetch
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(Response.json({ ...finished, providerResponse: { httpStatus: 400 } }));
  await expect(
    createQueryRunner(options)({ tool: free.provider + free.endpoint, args: {} }, interactive),
  ).rejects.toMatchObject({ code: "UPSTREAM", receipt: { reportedCostMicros: 0 } });
  expect((await new Ledger(options.kv).list())[0].resources).toEqual(finished.resources);
  expect(
    receiptFor(
      {
        ...finished,
        status: "COMPLETED",
        billing: { reportedCost: { ...finished.billing.reportedCost, unit: "CENT" } },
      },
      0,
      0,
    ).reportedCostMicros,
  ).toBeNull();
});
it("enforces single-page pricing", async () => {
  const options = kvSetup();
  const query = { tool: maps.provider + maps.endpoint, args: { body: { depth: 101 } } };
  options.fetch.mockResolvedValueOnce(Response.json(maps));
  await expect(
    createQueryRunner({ ...options, confirmation: { ...confirmation, query, maxCostMicros: 2000 } })(
      query,
      interactive,
    ),
  ).rejects.toThrow(/one page/);
});
it("requires a confirmed bound for per-result mail and never refreshes sends", async () => {
  const options = kvSetup();
  const query = { tool: mail.provider + mail.endpoint, args: { body: { to: ownerEmail } } };
  const confirm = { ...confirmation, query, maxCostMicros: 1000 };
  const runner = createQueryRunner({ ...options, pin: { ...pin, query }, confirmation: confirm });
  await expect(runner(query, preview)).rejects.toThrow(/confirmation/);
  for (let i = 0; i < 3; i++) options.fetch.mockResolvedValueOnce(Response.json(mail));
  await expect(runner(query, widget)).rejects.toThrow(/confirmation/);
  await expect(runner(query, interactive)).rejects.toThrow(/maximum result count/);
  options.fetch.mockResolvedValueOnce(
    Response.json({ ...finished, provider: mail.provider, endpoint: mail.endpoint, price: mail.price }),
  );
  await createQueryRunner({ ...options, confirmation: { ...confirm, maxResults: 1 } })(query, interactive);
  expect(options.fetch).toHaveBeenCalledTimes(4);
});
it("refuses additional, nested, unknown and unowned recipients", async () => {
  const options = kvSetup();
  for (const fixture of [sms, mail, photon]) {
    options.fetch.mockResolvedValueOnce(Response.json(fixture));
    const tool = await options.client.inspect(fixture.provider, fixture.endpoint);
    for (const body of [
      {},
      { to: "other@example.com" },
      { to: [ownerEmail, "other@example.com"] },
      { spaceId: "unknown" },
      ...["cc", "bcc", "replyTo", "headers", "recipient"].map((key) => ({
        to: ownerEmail,
        [key]: "other@example.com",
      })),
    ]) {
      expect(() => assertSendPolicy(tool, { body }, options)).toThrow();
    }
    expect(() =>
      assertSendPolicy(tool, { body: { to: ownerEmail }, queryParams: { to: "other@example.com" } }, options),
    ).toThrow();
  }
});
it("only binds a Photon space after a confirmed owner assignment", async () => {
  const options = kvSetup();
  const query = { tool: assign.provider + assign.endpoint, args: { body: { handle: "OWNER@example.com" } } };
  const message = { tool: photon.provider + photon.endpoint, args: { body: { spaceId: "fixture-space" } } };
  const approved = (q: typeof query | typeof message) =>
    createQueryRunner({ ...options, confirmation: { query: q, idempotencyKey: q.tool, maxCostMicros: 0 } });
  options.fetch
    .mockResolvedValueOnce(Response.json(photon))
    .mockResolvedValueOnce(Response.json(assign))
    .mockResolvedValueOnce(Response.json(assign))
    .mockResolvedValueOnce(
      Response.json({
        ...finished,
        endpoint: assign.endpoint,
        output: { handle: ownerEmail, spaceId: "fixture-space" },
      }),
    )
    .mockResolvedValueOnce(Response.json(photon))
    .mockResolvedValueOnce(Response.json({ ...finished, endpoint: photon.endpoint, runId: "fixture-send" }));
  await expect(approved(message)(message, interactive)).rejects.toThrow(/verified/);
  await expect(createQueryRunner(options)(query, interactive)).rejects.toThrow(/confirmation/);
  await approved(query)(query, interactive);
  await approved(message)(message, interactive);
  expect(await new Ledger(options.kv).list()).toHaveLength(2);
});
