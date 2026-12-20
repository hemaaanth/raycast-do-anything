import { expect, it, vi } from "vitest";
import { MonidClient } from "../../../src/core/monid";
import { classifyPrice } from "../../../src/core/contracts";
import finished from "../fixtures/r0-photon-platforms-list.json";
import cards from "../fixtures/d2-email.json";
import weather from "../fixtures/i-weather.json";
import search from "../fixtures/i-exa-search.json";
import wallet from "../fixtures/wallet.json";

const { provider, endpoint } = finished;
const request = { provider, endpoint, input: {}, maxCostMicros: 0, idempotencyKey: "test-confirmation" };
const accepted = {
  ...finished,
  status: "RUNNING",
  billing: undefined,
  output: undefined,
  providerResponse: undefined,
  completedAt: undefined,
};
function setup(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift()!);
  return { fetch, client: new MonidClient({ apiKey: "fixture", fetch }) };
}

it("uses the current ranked cards and converts inspect input locations to a schema", async () => {
  const { fetch, client } = setup(...[cards, weather, search, wallet].map((v) => Response.json(v)));
  const tools = await client.discover("email");
  expect(tools[0].title).toBe(cards.items[0].displayName);
  expect(classifyPrice(tools[0].price)).toEqual({ kind: "estimate", unitPriceMicros: 1000 });
  expect(fetch.mock.calls[0][0]).toMatch(/discover\/endpoints$/);
  const inspected = await client.inspect(weather.provider, weather.endpoint);
  expect(inspected.inputSchema.properties).toEqual({ body: weather.input.body });
  expect(classifyPrice(inspected.price)).toEqual({ kind: "exact", amountMicros: 950 });
  expect(classifyPrice((await client.inspect(search.provider, search.endpoint)).price).kind).toBe("unsupported");
  expect(await client.walletBalance()).toEqual(wallet);
});

it("polls a 202 through rate limiting and sends a single tagged POST", async () => {
  const { fetch, client } = setup(
    Response.json(accepted, { status: 202, headers: { "Retry-After": "0" } }),
    new Response(null, { status: 429, headers: { "Retry-After": "0" } }),
    Response.json(finished),
  );
  expect(await client.run(request)).toEqual(finished);
  expect(fetch.mock.calls.map(([, o]) => o?.method)).toEqual(["POST", "GET", "GET"]);
  const opts = fetch.mock.calls[0][1]!;
  expect(JSON.parse(String(opts.body))).toEqual({
    provider,
    endpoint,
    input: {},
    tag: "raycast-do-anything",
    maxCost: 0,
  });
  expect(opts.headers).toMatchObject({ "idempotency-key": request.idempotencyKey });
  expect(fetch.mock.calls[1][0]).toContain("/runs/" + finished.runId);
});

it.each([
  [401, "BAD_KEY"],
  [402, "NO_FUNDS"],
  [429, "RATE_LIMIT"],
  [400, "MAX_COST_EXCEEDED"],
  [503, "UPSTREAM"],
] as const)("maps HTTP %i", async (status, code) => {
  const { client } = setup(Response.json({ errorCode: code }, { status, headers: { "Retry-After": "3" } }));
  await expect(client.run(request)).rejects.toMatchObject({ code, retryAfterMs: 3000 });
});
it.each([200, 502])("retains billable provider failures with HTTP %i", async (status) => {
  const run = { ...finished, providerResponse: { httpStatus: 502 } };
  await expect(setup(Response.json(run, { status })).client.run(request)).rejects.toMatchObject({
    code: "UPSTREAM",
    run,
  });
});
it("recognizes a blocked run with HTTP 200", async () => {
  await expect(setup(Response.json({ ...finished, status: "BLOCKED" })).client.run(request)).rejects.toMatchObject({
    code: "BLOCKED",
  });
});
it("honors Retry-After when it exceeds the remaining deadline", async () => {
  const { fetch, client } = setup(Response.json(accepted, { status: 202, headers: { "Retry-After": "1" } }));
  await expect(client.run(request, { timeoutMs: 500 })).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(fetch).toHaveBeenCalledOnce();
});
it("cancels polling and distinguishes transport failure", async () => {
  const { client, fetch } = setup();
  const controller = new AbortController();
  const result = client.waitForRun(finished.runId, { signal: controller.signal });
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: "ABORTED" });
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockRejectedValueOnce(new Error());
  await expect(client.run(request)).rejects.toMatchObject({ code: "NETWORK" });
});
